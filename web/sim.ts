import { ChatRequest, ChatResponse, LLMProvider, ProviderError, errorFromStatus } from '../src/types';

/** How a simulated provider behaves. The visitor picks one per provider. */
export const BEHAVIOURS = {
  healthy: 'Healthy',
  prose: 'Answers in prose first',
  slow: 'Hangs (times out)',
  flaky: 'Flaky (fails every other call)',
  rate_limit: 'Rate limited (429)',
  server: 'Server error (500)',
  auth: 'Bad API key (401)',
  bad_request: 'Rejects request (400)',
} as const;

export type Behaviour = keyof typeof BEHAVIOURS;

const STATUS: Partial<Record<Behaviour, number>> = { rate_limit: 429, server: 500, auth: 401, bad_request: 400 };
const LATENCY_MS = 350;

/** Stands in for a real adapter, so the page needs no API key and nothing is billed. */
export class SimProvider implements LLMProvider {
  behaviour: Behaviour = 'healthy';
  private calls = 0;

  constructor(readonly name: string, private log: (line: string) => void) {}

  chat(req: ChatRequest): Promise<ChatResponse> {
    const behaviour = this.behaviour;
    const call = ++this.calls;
    this.log(`→ calling ${this.name}`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          const status = behaviour === 'flaky' && call % 2 === 1 ? 500 : STATUS[behaviour];
          if (status) return reject(errorFromStatus(this.name, status, 'simulated'));
          const repaired = req.messages.some((m) => m.content.startsWith('That was not valid'));
          const wantsJson = req.messages.some((m) => m.content.startsWith('Reply with a single JSON'));
          const prose = !wantsJson || (behaviour === 'prose' && !repaired);
          resolve({
            text: prose ? 'Sure! The person is Ada and she is 36.' : '{"name": "Ada", "age": 36}',
            model: 'sim',
            provider: this.name,
            latencyMs: LATENCY_MS,
            usage: { inputTokens: 420, outputTokens: 90 },
          });
        },
        behaviour === 'slow' ? 60_000 : LATENCY_MS,
      );
      req.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new ProviderError(`${this.name} aborted`, 'network', this.name));
      });
    });
  }
}
