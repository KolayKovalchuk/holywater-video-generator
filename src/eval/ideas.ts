import { readFile } from 'node:fs/promises';
import { z } from 'zod';

/** The eval set: each idea names the hard case it covers and the line it must speak. */
export const EvalIdeaSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  case: z.string(),
  idea: z.string(),
  expectedLine: z.string(),
});
export type EvalIdea = z.infer<typeof EvalIdeaSchema>;

export async function loadIdeas(file: string): Promise<EvalIdea[]> {
  const ideas = z.array(EvalIdeaSchema).parse(JSON.parse(await readFile(file, 'utf8')));
  const ids = new Set<string>();
  for (const i of ideas) {
    if (ids.has(i.id)) throw new Error(`duplicate eval id ${i.id}`);
    ids.add(i.id);
  }
  return ideas;
}
