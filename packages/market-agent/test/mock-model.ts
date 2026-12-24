import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

type Call = [toolName: string, input: object];

const asList = (step: Call | Call[]): Call[] =>
  Array.isArray(step[0]) ? (step as Call[]) : [step as Call];

/**
 * MOCK model for tests: plays the tool calls in order, then ends with `ending`.
 * A list of calls in one place is sent in parallel, as the real model sometimes does.
 * Each request reports 10 tokens in and 5 out.
 */
export function scriptedModel(
  calls: (Call | Call[])[],
  {
    ending = 'answer',
    answer = 'done',
    delayMs = 0,
  }: { ending?: 'answer' | 'loop' | number; answer?: string; delayMs?: number } = {},
) {
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 5, text: 5, reasoning: undefined },
  };
  let step = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const call = calls[step] ?? (ending === 'loop' ? calls.at(-1) : undefined);
      step += 1;
      if (call) {
        return {
          content: asList(call).map(([toolName, input], i) => ({
            type: 'tool-call' as const,
            toolCallId: `call-${step}-${i}`,
            toolName,
            input: JSON.stringify(input),
          })),
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage,
          warnings: [],
        };
      }
      if (typeof ending === 'number') {
        throw new APICallError({
          message: 'mock provider error',
          url: 'mock',
          requestBodyValues: {},
          statusCode: ending,
        });
      }
      return {
        content: [{ type: 'text' as const, text: answer }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}
