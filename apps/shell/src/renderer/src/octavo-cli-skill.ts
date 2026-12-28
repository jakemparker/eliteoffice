import type { CliSkill } from '@genoffice/agent-core'
import { COMMAND_NAME, brandName } from '@genoffice/i18n'

/**
 * Octavo: the assistant is told about the command line under its new name, so
 * that is the name its answers use. The tool keeps its id, run_genoffice: it is
 * never shown, and saved chats refer to it.
 */
export function withOctavoCommand(skill: CliSkill): CliSkill {
  return {
    ...skill,
    systemPrompt: brandName(skill.systemPrompt),
    tools: skill.tools.map((tool) => ({ ...tool, description: brandName(tool.description) })),
    // only the heading: the rest is the user's own folders
    buildContext: () => (skill.buildContext?.() ?? '').replace(/^genoffice/, COMMAND_NAME),
    executeTool: async (call, ...rest) => {
      const result = await skill.executeTool(call, ...rest)
      return { ...result, summary: result.summary.replace(/^genoffice/, COMMAND_NAME) }
    },
  }
}
