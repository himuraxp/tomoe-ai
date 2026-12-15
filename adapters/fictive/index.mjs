export const id = "fictive";

export function createAdapter(config) {
  if (!config || config.model === undefined) throw new Error("fictive adapter requires a model");
  return {
    id,
    model: config.model,
    async complete(messages) {
      return {
        role: "assistant",
        text: `fictive reply for ${config.model} (${messages.length} messages)`,
      };
    },
  };
}
