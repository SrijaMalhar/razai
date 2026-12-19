/** Operations that only read. They go to the `view` query; every other operation goes to the `act` mutation. */
export const READ_OPS = new Set(['me', 'dashboard', 'compare', 'frostline', 'myRuns', 'incoming', 'bundleHistory', 'custody', 'auditCustody']);
