import { main, workflowCommand } from './notify.js'

main(process.env).catch((err) => {
  console.log(workflowCommand('error', err.cause ? `${err.message}: ${err.cause.message || err.cause.code}` : err.message))
  process.exitCode = 1
})
