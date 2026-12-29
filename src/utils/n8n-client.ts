import axios, { type AxiosInstance, type AxiosError } from 'axios';
import logger from './logger.js';
import type {
  N8NClientOptions,
  N8NWebhookPayload,
  N8NWorkflowResult,
  ConversationContextRow,
} from '../types/n8n.js';

/**
 * A webhook URL as it may appear in a log: scheme and host only. The path names
 * the workflow, and for a webhook without authentication it is all that
 * protects it.
 */
export function redactWebhookUrl(url: string): string {
  try {
    return `${new URL(url).origin}/[REDACTED]`;
  } catch {
    return '[REDACTED]';
  }
}

/**
 * The statuses of a proxy that gave up waiting for n8n; 524 is Cloudflare's. The
 * request has reached n8n by then, as one that timed out here has.
 */
const GATEWAY_TIMEOUTS = new Set([504, 524]);

/** Of what the workflow answers no more than this is logged, as SECURITY.md says. */
const LOGGED_ANSWER_LENGTH = 100;

class N8NClient {
  private workflowUrl: string;
  private apiKey: string;
  private maxRetries: number;
  private retryDelay: number;
  private client: AxiosInstance;

  constructor(
    workflowUrl: string,
    apiKey: string = '',
    options: N8NClientOptions = {}
  ) {
    this.workflowUrl = workflowUrl;
    this.apiKey = apiKey;
    this.maxRetries = options.maxRetries ?? 3;
    this.retryDelay = options.retryDelay ?? 1000;

    this.client = axios.create({
      timeout: options.timeout ?? 120000,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (apiKey) {
      this.client.defaults.headers['X-API-Key'] = apiKey;
    }
  }

  private async sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private isRetryableError(error: AxiosError): boolean {
    // A request that timed out has most likely reached n8n and is still being
    // processed; resending it would run the workflow (and the LLM) twice.
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return false;
    }
    if (!error.response) {
      return true;
    }

    const status = error.response.status;
    if (GATEWAY_TIMEOUTS.has(status)) return false;
    return status >= 500 || status === 429;
  }

  async triggerWorkflow(
    data: N8NWebhookPayload,
    retryCount: number = 0
  ): Promise<N8NWorkflowResult> {
    try {
      logger.info('Triggering n8n workflow', {
        attempt: retryCount + 1,
        maxRetries: this.maxRetries,
        dataSize: JSON.stringify(data).length,
      });

      const response = await this.client.post(this.workflowUrl, data);

      logger.info('✅ Workflow triggered successfully', {
        status: response.status,
        hasData: !!response.data,
        dataType: typeof response.data,
        dataKeys: response.data ? Object.keys(response.data) : [],
        hasResponseField: response.data?.response !== undefined,
      });

      logger.debug('n8n response data:', {
        data: JSON.stringify(response.data).substring(0, LOGGED_ANSWER_LENGTH),
      });

      return {
        success: true,
        data: response.data,
        status: response.status,
      };
    } catch (error) {
      const axiosError = error as AxiosError;
      const isRetryable = this.isRetryableError(axiosError);
      const canRetry = retryCount < this.maxRetries && isRetryable;

      logger.error('❌ Error triggering workflow', {
        error: axiosError.message,
        status: axiosError.response?.status,
        statusText: axiosError.response?.statusText,
        url: redactWebhookUrl(this.workflowUrl),
        attempt: retryCount + 1,
        isRetryable,
        willRetry: canRetry,
      });

      if (canRetry) {
        const delay = this.retryDelay * Math.pow(2, retryCount);
        logger.info(`Retrying in ${delay}ms...`, { attempt: retryCount + 2 });

        await this.sleep(delay);
        return this.triggerWorkflow(data, retryCount + 1);
      }

      const status = axiosError.response?.status;
      return {
        success: false,
        // Whoever asked is told of a timeout, by this word in the error.
        error:
          status !== undefined && GATEWAY_TIMEOUTS.has(status)
            ? `Gateway timeout: ${axiosError.message}`
            : axiosError.message,
        status,
        isRetryable,
      };
    }
  }

  async sendMessage(
    userId: string,
    userName: string,
    message: string,
    serverId: string,
    mode: string = 'chat',
    conversationContext: ConversationContextRow[] | null = null
  ): Promise<N8NWorkflowResult> {
    if (!userId || !userName || !message) {
      logger.error('Invalid input to sendMessage', {
        userId,
        userName,
        messagePresent: !!message,
      });
      return {
        success: false,
        error: 'Invalid input parameters',
      };
    }

    const payload: N8NWebhookPayload = {
      userId,
      userName,
      message,
      serverId,
      mode,
      timestamp: new Date().toISOString(),
      platform: 'discord',
    };

    if (
      conversationContext &&
      Array.isArray(conversationContext) &&
      conversationContext.length > 0
    ) {
      payload.conversationContext = conversationContext.map((msg) => ({
        userMessage: msg.user_message,
        aiResponse: msg.ai_response,
        timestamp: msg.timestamp.toISOString(),
      }));

      logger.debug('Added conversation context to payload', {
        contextMessages: conversationContext.length,
      });
    }

    return this.triggerWorkflow(payload);
  }
}

export default N8NClient;
