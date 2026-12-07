import type { Project } from './context.ts'
import { readDeploymentHistory } from '../branch-deployment.ts'

export type DeploymentBaseline = { status: 'unused' | 'unknown' | 'pending' } | { status: 'confirmed', sha: string }

export function readPrevious(project: Project, task: string, detect: boolean, eventBase: string, env: NodeJS.ProcessEnv) {
  let deployment: DeploymentBaseline = { status: 'unused' }
  if (detect && (task === 'ci' || task === 'artifact') && project.tasks.deploy && project.config.artifact['build-paths']?.length) {
    if (env.XOVA_DEFER_DEPLOYMENT_HISTORY === 'true') {
      deployment = { status: 'pending' }
      return { eventBase, deployment }
    }
    const result = readDeploymentHistory({
      ...env,
      CONFIG_FILE: project.source.file,
      PROVIDER: project.config.artifact.provider,
      DEPLOYMENT_ENVIRONMENT: project.config.artifact.environment,
    })
    deployment = result['base-sha']
      ? { status: 'confirmed', sha: result['base-sha'] }
      : { status: 'unknown' }
  }
  return { eventBase, deployment }
}
