import { client } from './client';

export interface SiliconflowKeyStatus {
  has_key: boolean;
  masked_key: string | null;
  updated_at: string | null;
}

export interface SiliconflowKeyVerifyResult {
  valid: boolean;
  message: string;
}

export async function getSiliconflowKeyStatus(): Promise<SiliconflowKeyStatus> {
  const res = await client.get('/settings/siliconflow');
  return res.data;
}

export async function updateSiliconflowKey(apiKey: string): Promise<SiliconflowKeyStatus> {
  const res = await client.put('/settings/siliconflow', { api_key: apiKey });
  return res.data;
}

export async function deleteSiliconflowKey(): Promise<SiliconflowKeyStatus> {
  const res = await client.delete('/settings/siliconflow');
  return res.data;
}

export async function verifySiliconflowKey(apiKey: string): Promise<SiliconflowKeyVerifyResult> {
  const res = await client.post('/settings/siliconflow/verify', { api_key: apiKey });
  return res.data;
}