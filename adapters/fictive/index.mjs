export const id = "fictive";

export function createAdapter(config) {
  if (!config || typeof config.model !== "string" || config.model.length === 0) throw new Error("fictive adapter requires a non-empty model string");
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
