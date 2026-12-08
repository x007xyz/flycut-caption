// Cohere 模型文件解包后存入 Cache API，与 transformers.js 的 transformers-cache 分开。

export const COHERE_CACHE_NAME = 'flycut-cohere-cache';

export function cohereRepoUrl(modelId: string, revision = 'main'): string {
  return `https://huggingface.co/${modelId}/resolve/${revision}`;
}

/** 所有文件都下载并校验通过后才写入的标记 */
export function cohereCompleteKey(modelId: string, revision?: string): string {
  return `${cohereRepoUrl(modelId, revision)}/.flycut-complete`;
}
