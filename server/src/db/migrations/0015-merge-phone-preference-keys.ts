import { createHash } from 'node:crypto'

/**
 * The classic phone Settings wrote three preferences under its own keys. Both
 * layouts now read the desktop keys, so each phone value moves to its desktop
 * key unless that key already holds one, and the phone keys go away.
 */
export const MERGE_PHONE_PREFERENCE_KEYS_SQL = `
UPDATE user_preferences
   SET prefs = (prefs - 'notify.group_pull' - 'notify.mention' - 'agents.new_tools_ok')
     || CASE WHEN prefs ? 'notify.group_pull' AND NOT prefs ? 'notify.group_pulled'
             THEN jsonb_build_object('notify.group_pulled', prefs -> 'notify.group_pull')
             ELSE '{}'::jsonb END
     || CASE WHEN prefs ? 'notify.mention' AND NOT prefs ? 'notify.whisper_mention'
             THEN jsonb_build_object('notify.whisper_mention', prefs -> 'notify.mention')
             ELSE '{}'::jsonb END
     || CASE WHEN prefs ? 'agents.new_tools_ok' AND NOT prefs ? 'priv.allow_new_tools'
             THEN jsonb_build_object('priv.allow_new_tools', prefs -> 'agents.new_tools_ok')
             ELSE '{}'::jsonb END
 WHERE prefs ?| ARRAY['notify.group_pull', 'notify.mention', 'agents.new_tools_ok'];
`

export function mergePhonePreferenceKeysChecksum(): string {
  return createHash('sha256').update(MERGE_PHONE_PREFERENCE_KEYS_SQL).digest('hex')
}
