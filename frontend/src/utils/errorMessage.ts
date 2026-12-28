import type { Task } from '@/types';

const FRIENDLY_MESSAGES: Record<string, string> = {
  PAYMENT_REQUIRED: '余额不足，请充值后重试（余额消耗非本网站导致，如账号欠费免费模型同样无法调用）',
  RATE_LIMITED: '解析请求频率超限，建议配置自定义 API 密钥后重试',
  LLM_SERVICE_UNAVAILABLE: 'AI 服务暂时受限，请稍后重试',
  LLM_PARTIAL_FAIL: '部分解析失败，已生成的内容已保存，可重试补全',
  LLM_ERROR: 'AI 解析失败，请重试',
  LLM_TIMEOUT: 'AI 解析超时，请重试',
  ASR_ERROR: '语音识别失败，请重试',
  ASR_TIMEOUT: '语音识别超时，请重试',
  TOTAL_TIMEOUT: '任务整体超时，请重试',
  TIMEOUT: '任务超时，请重试',
  COOKIES_EXPIRED: '登录已过期，请重新登录后再试',
  COURSEWARE_STREAM_MISSING: '课件视频流不可用，课件提取已跳过',
  EXTERNAL_API_ERROR: '外部服务异常，请重试',
  IO_ERROR: '文件处理异常，请重试',
  PIPELINE_ERROR: '解析失败，请重试',
};

export function getFriendlyErrorMessage(task: Task): string {
  if (task.error_code && FRIENDLY_MESSAGES[task.error_code]) {
    return FRIENDLY_MESSAGES[task.error_code];
  }
  if (task.error_message) {
    if (task.error_message.includes('451') || task.error_message.includes('Unavailable For Legal Reasons')) {
      return 'AI 服务暂时受限，请稍后重试';
    }
    return task.error_message;
  }
  return '解析失败，请重试';
}