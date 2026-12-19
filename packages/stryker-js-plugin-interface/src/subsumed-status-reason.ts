import { ignoreStatusReasonText } from './ignore-rule.schema.js'
import type { Subsumed } from './Mutant.schema.js'

export const subsumedStatusReason = (subsumed: Subsumed): string =>
  ignoreStatusReasonText({
    code: 'redundant-relational',
    detail: `subsumed by ${subsumed.dominators[0]} (${subsumed.rule}): every test that kills ${
      subsumed.dominators[0]
    } kills this mutant, so act on ${subsumed.dominators[0]}, or set mutator.mutantSetPolicy 'full' to run it`,
  })
