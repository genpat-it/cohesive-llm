import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {inferenceProfile} from './inference-profile.ts';
import {controllerMode} from './controller-mode.ts';
export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// A study worker inherits only controller-selected settings. Its repository .env is private.
if(process.env.IZS_ISOLATED_STUDY_WORKER!=='1' && process.env.STUDIO_SKIP_ENV_FILE!=='1'){
 try { process.loadEnvFile(resolve(ROOT, '.env')); } catch (e:any) { if(e.code !== 'ENOENT') throw e; }
}
export const config = {
  host:process.env.HOST ?? '127.0.0.1', port:Number(process.env.PORT ?? 8787),
  runtime:resolve(process.env.IZS_RUNTIME ?? resolve(ROOT,'.runtime/app')),
  origins:(process.env.FRONTEND_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',').map(x=>x.trim()),
  secureCookies:process.env.COOKIE_SECURE === 'true',
  modelUrl:process.env.LLM_BASE_URL ?? 'http://127.0.0.1:18005/v1',
  model:process.env.LLM_MODEL ?? 'qwen4-35b-a3b-w4a16',
  modelKey:process.env.LLM_API_KEY ?? 'local',
  context:65536, outputTokens:Number(process.env.LLM_OUTPUT_TOKENS ?? 16384),
  thinking:process.env.LLM_ENABLE_THINKING!=='false',
  inferenceProfile:inferenceProfile(process.env.IZS_PI_INFERENCE_PROFILE ? JSON.parse(process.env.IZS_PI_INFERENCE_PROFILE) : undefined),
  controllerMode:controllerMode(process.env.IZS_CONTROLLER_MODE??'legacy'),
  maxCalls:Number(process.env.MAX_MODEL_CALLS ?? 0), timeoutMs:Number(process.env.JOB_TIMEOUT_MS ?? 0),
  workerImage:process.env.WORKER_IMAGE ?? 'izs-agent-worker:0.1.0',
  localWorker:process.env.IZS_LOCAL_WORKER === '1'||process.env.IZS_TRUSTED_LOCAL_WORKER === '1',
  nextflow:process.env.NEXTFLOW_VERSION ?? '26.10.5',
  parser:(process.env.NXF_SYNTAX_PARSER??'v2') as 'v1'|'v2',
  lspJar:process.env.NEXTFLOW_LSP_JAR ?? resolve(ROOT,'.tools/language-server-26.10.2.jar'),
  publicSources:resolve(process.env.PUBLIC_SOURCES_DIR ?? resolve(ROOT,'data/public')),
};
if(config.localWorker && !['127.0.0.1','localhost','::1'].includes(config.host)) throw new Error('Trusted local workers require a loopback-only API. Use container workers for hosting.');
if(!Number.isSafeInteger(config.maxCalls)||config.maxCalls<0) throw new Error('MAX_MODEL_CALLS must be a nonnegative integer; 0 means no call cap');
if(!Number.isSafeInteger(config.timeoutMs)||config.timeoutMs<0) throw new Error('JOB_TIMEOUT_MS must be a nonnegative integer; 0 means cancellation only');
if(!['v1','v2'].includes(config.parser))throw new Error('NXF_SYNTAX_PARSER must be v1 or v2');
