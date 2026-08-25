/** Fixed byte limits for model-visible clarification interpretation data and persisted model output. */

/** Maximum reply text retained for one model interpretation request. */
export const DEFAULT_MAX_REPLY_BYTES = 32_768
/** Maximum persisted evidence context exposed to one model interpretation request. */
export const DEFAULT_MAX_EVIDENCE_SUMMARY_BYTES = 8_192
/** Maximum sender text exposed to one model interpretation request. */
export const DEFAULT_MAX_REPLY_SENDER_BYTES = 320
/** Maximum subject text exposed to one model interpretation request. */
export const DEFAULT_MAX_REPLY_SUBJECT_BYTES = 1_024
/** Maximum received-at text exposed to one model interpretation request. */
export const DEFAULT_MAX_REPLY_RECEIVED_AT_BYTES = 64
/** Maximum UTF-8 bytes persisted for one model-provided claimed value. */
export const DEFAULT_MAX_INTERPRETATION_VALUE_BYTES = 8_192
/** Maximum UTF-8 bytes persisted for one model-provided summary. */
export const DEFAULT_MAX_INTERPRETATION_SUMMARY_BYTES = 4_096
/** Maximum UTF-8 bytes persisted for one model-provided support excerpt. */
export const DEFAULT_MAX_INTERPRETATION_SUPPORT_BYTES = 4_096
