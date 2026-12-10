import type { AiRole, ModelChoices } from '../../api';
import { t } from '../../i18n';

/**
 * The model of a conversation, among those the organization offers to the
 * team. "Default" follows the model the organization set for the task. Shown
 * only when there is a choice: one model needs no control.
 */
export function ModelPicker(props: {
  choices: ModelChoices | null;
  role: AiRole;
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
}) {
  const { choices, role, value } = props;
  if (!choices) return null;
  const fallback = choices.defaults[role];
  if (!choices.models.some((m) => m.id !== fallback?.id)) return null;
  return (
    <select
      className="chat-model"
      aria-label={t('chat.model')}
      title={t('chat.model')}
      value={value ?? ''}
      disabled={props.disabled}
      onChange={(e) => props.onChange(e.target.value || null)}
    >
      <option value="">{fallback ? t('chat.model.default', { model: fallback.label }) : t('chat.model.defaultPlain')}</option>
      {choices.models.map((m) => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </select>
  );
}
