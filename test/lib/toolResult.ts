type Executable = { execute: (args: unknown) => Promise<string> };

export async function runJson(tool: unknown, args: unknown): Promise<any> {
  const out = await (tool as Executable).execute(args);
  return JSON.parse(out);
}
