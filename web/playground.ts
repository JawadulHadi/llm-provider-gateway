import * as z from 'zod';
import { AllProvidersFailedError, Attempt, Gateway } from '../src/gateway';
import { StructuredOutputError, chatJson } from '../src/structured';
import { BEHAVIOURS, Behaviour, SimProvider } from './sim';

const PROVIDERS = ['primary', 'secondary', 'local'] as const;
// Example prices in USD per million tokens, not any vendor's real price list.
const PRICES = { 'primary:sim': { inputPerMTok: 3, outputPerMTok: 15 }, 'secondary:sim': { inputPerMTok: 0.5, outputPerMTok: 1.5 }, 'local:sim': { inputPerMTok: 0, outputPerMTok: 0 } };

const SCENARIOS: Record<string, [Behaviour, Behaviour, Behaviour]> = {
  'All healthy': ['healthy', 'healthy', 'healthy'],
  'Rate limit → fallback': ['rate_limit', 'healthy', 'healthy'],
  'Primary hangs': ['slow', 'healthy', 'healthy'],
  'Two outages': ['server', 'auth', 'healthy'],
  'Everything down': ['server', 'server', 'server'],
  'Messy JSON repaired': ['prose', 'healthy', 'healthy'],
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const num = (id: string) => {
  const el = $<HTMLInputElement>(id);
  const v = Math.min(Number(el.max), Math.max(Number(el.min), Number(el.value) || 0));
  el.value = String(v);
  return v;
};
function el(tag: string, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

let startedAt = performance.now();
function log(line: string, tone = '') {
  const item = el('li', '', tone);
  item.append(el('time', `${((performance.now() - startedAt) / 1000).toFixed(2)}s`), line);
  const list = $('log');
  list.append(item);
  list.scrollTop = list.scrollHeight;
}

const sims = PROVIDERS.map((name) => new SimProvider(name, (line) => log(line)));
let gateway: Gateway;

function logAttempt(a: Attempt) {
  if (a.skipped) log(`↷ ${a.provider} skipped: circuit open`, 'skip');
  else if (a.ok) log(`✓ ${a.provider} answered in ${Math.round(a.latencyMs)} ms`, 'ok');
  else log(`✗ ${a.provider}: ${a.kind}`, 'fail');
}
let running: AbortController | undefined;

function newGateway() {
  gateway = new Gateway(sims, {
    maxRetries: num('retries'),
    timeoutMs: num('timeout'),
    baseDelayMs: 400,
    maxDelayMs: 2000,
    breaker: { failureThreshold: num('threshold'), cooldownMs: num('cooldown') * 1000 },
    prices: PRICES,
    onAttempt: logAttempt,
    sleep: (ms) => {
      log(`… backing off ${Math.round(ms)} ms before retrying`, 'wait');
      return new Promise((r) => setTimeout(r, ms));
    },
  });
}

const cards = sims.map((sim, i) => {
  const card = el('article');
  const select = document.createElement('select');
  select.setAttribute('aria-label', `${sim.name} behaviour`);
  for (const [value, label] of Object.entries(BEHAVIOURS)) select.add(new Option(label, value));
  select.onchange = () => { sim.behaviour = select.value as Behaviour; };
  const badge = el('span', '', 'badge');
  const stats = el('p', '', 'stats');
  const title = el('h3', `${i + 1}. ${sim.name}`);
  title.append(badge);
  card.append(title, select, stats);
  $('providers').append(card);
  return { sim, select, badge, stats };
});

function refresh() {
  const report = gateway.report();
  for (const { sim, badge, stats } of cards) {
    const c = gateway.circuit(sim.name);
    badge.textContent = c.state === 'open' ? `open ${Math.ceil(c.retryInMs / 1000)}s` : c.state === 'half_open' ? 'half-open' : 'closed';
    badge.className = `badge ${c.state}`;
    const s = report[sim.name];
    stats.textContent = `${s?.calls ?? 0} ok · ${s?.failures ?? 0} failed · $${(s?.costUsd ?? 0).toFixed(5)}`;
  }
}


async function send() {
  running = new AbortController();
  startedAt = performance.now();
  $('log').replaceChildren();
  $<HTMLButtonElement>('send').disabled = true;
  $<HTMLButtonElement>('cancel').disabled = false;
  $('result').textContent = 'Running…';
  const request = { messages: [{ role: 'user' as const, content: 'Extract the person: Ada, 36' }], signal: running.signal };
  try {
    const json = $<HTMLInputElement>('json').checked;
    const out = json
      ? await chatJson(gateway, request, z.object({ name: z.string(), age: z.number() }))
      : { result: await gateway.chat(request), data: undefined, repairs: 0 };
    const { response, costUsd } = out.result;
    if (out.repairs) log(`⟳ answer failed validation, repaired after ${out.repairs} retry`, 'wait');
    $('result').textContent = [
      json ? `Validated data: ${JSON.stringify(out.data)}` : `Answer: ${response.text}`,
      `Served by ${response.provider} · cost $${(costUsd ?? 0).toFixed(5)} · ${((performance.now() - startedAt) / 1000).toFixed(2)}s`,
    ].join('\n');
  } catch (err) {
    if (running.signal.aborted) {
      log('■ cancelled by you: no retry, no fallback, nothing counted against the provider', 'skip');
      $('result').textContent = 'Cancelled.';
    } else if (err instanceof AllProvidersFailedError) {
      $('result').textContent = err.message;
    } else {
      $('result').textContent = err instanceof StructuredOutputError ? `${err.message}: ${err.lastText}` : String(err);
    }
  } finally {
    $<HTMLButtonElement>('send').disabled = false;
    $<HTMLButtonElement>('cancel').disabled = true;
    refresh();
  }
}

function reset() {
  running?.abort();
  newGateway();
  $('log').replaceChildren();
  $('result').textContent = 'Pick a scenario or set each provider, then send a request.';
  refresh();
}

for (const [label, behaviours] of Object.entries(SCENARIOS)) {
  const button = el('button', label) as HTMLButtonElement;
  button.type = 'button';
  button.onclick = () => {
    cards.forEach(({ sim, select }, i) => { select.value = sim.behaviour = behaviours[i]!; });
    $<HTMLInputElement>('json').checked = label === 'Messy JSON repaired';
    reset();
    void send();
  };
  $('scenarios').append(button);
}

$('send').onclick = () => void send();
$('cancel').onclick = () => running?.abort();
$('reset').onclick = reset;
for (const id of ['retries', 'timeout', 'threshold', 'cooldown']) $(id).onchange = reset;
reset();
setInterval(refresh, 500);
