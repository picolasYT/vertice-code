// OpenCode custom tool. The orchestrator creates the new task when it sees the completed call.
export default {
  description: 'Delegate a new task to a new teammate. Only for necessary work that no one on the team already has.',
  args: {
    title: { type: 'string', description: 'Short task title' },
    description: { type: 'string', description: 'Self-contained description with acceptance criteria' },
    role: { type: 'string', description: 'programmer, designer, researcher, tester, reviewer or optimizer' },
  },
  async execute(args) {
    return `Task "${args.title}" delegated. It starts when your current task finishes.`
  },
}
