import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

type Call = [toolName: string, input: object];

/**
 * MOCK model for tests: plays the tool calls in order, then ends with `ending`.
 * Each request reports 10 tokens in and 5 out.
 */
export function scriptedModel(
  calls: Call[],
  { ending = 'answer', delayMs = 0 }: { ending?: 'answer' | 'loop' | number; delayMs?: number } = {},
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
        const [toolName, input] = call;
        return {
          content: [
            {
              type: 'tool-call' as const,
              toolCallId: `call-${step}`,
              toolName,
              input: JSON.stringify(input),
            },
          ],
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
        content: [{ type: 'text' as const, text: 'done' }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}
