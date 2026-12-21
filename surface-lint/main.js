import { main } from './shell.js'

process.exitCode = main(process.argv.slice(2))
