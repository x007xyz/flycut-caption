// ASR 模型能力类型

/** 模型时间戳能力（用于按字词删除等能力提示） */
export interface ModelTimestampDto {
  level: 'segment' | 'token' | 'word' | string;
  source?: string;
  required_vad?: boolean;
  token_timestamp_verified: boolean;
}
