// OpenCode custom tool. The orchestrator routes the message when it sees the completed call.
export default {
  description: 'Send a message to a teammate of your Vértice Orchestra team (use their exact name).',
  args: {
    to: { type: 'string', description: 'Teammate name' },
    message: { type: 'string', description: 'What you want to tell or ask them' },
  },
  async execute(args) {
    return `Message queued for ${args.to}.`
  },
}
