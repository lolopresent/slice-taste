import {
    event_types,
    eventSource,
    extension_prompt_roles as roles,
    extension_prompt_types as positions,
    saveSettingsDebounced,
    setExtensionPrompt,
} from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';

const MODULE = 'jogak_prom';
const MAX_DEPTH = 999;
const defaults = {
    enabled: true,
    text: '',
    position: positions.IN_CHAT,
    depth: 4,
    role: roles.SYSTEM,
};

function normalizeDepth(value) {
    const depth = Number(value);
    return Number.isFinite(depth) ? Math.min(MAX_DEPTH, Math.max(0, Math.trunc(depth))) : defaults.depth;
}

jQuery(() => {
    const settings = { ...defaults, ...extension_settings[MODULE] };
    const panel = $(`
        <details class="jogak-prom-settings">
            <summary><b>조각프롬 자동삽입</b></summary>
            <label class="checkbox_label">
                <input id="jogak_enabled" type="checkbox">
                <span>사용</span>
            </label>
            <label for="jogak_text">조각프롬 내용</label>
            <textarea id="jogak_text" class="text_pole textarea_compact" rows="8"
                placeholder="여기에 조각프롬을 붙여넣으세요"></textarea>
            <label for="jogak_position">삽입 위치</label>
            <select id="jogak_position" class="text_pole">
                <option value="${positions.IN_PROMPT}">프롬프트 안</option>
                <option value="${positions.IN_CHAT}">채팅 안 (깊이 지정)</option>
                <option value="${positions.BEFORE_PROMPT}">프롬프트 맨 앞</option>
            </select>
            <label for="jogak_depth">깊이 (0 = 맨 마지막 메시지 바로 뒤)</label>
            <input id="jogak_depth" type="number" class="text_pole" min="0" max="${MAX_DEPTH}" step="1">
            <label for="jogak_role">역할</label>
            <select id="jogak_role" class="text_pole">
                <option value="${roles.SYSTEM}">system</option>
                <option value="${roles.USER}">user</option>
                <option value="${roles.ASSISTANT}">assistant</option>
            </select>
        </details>`);

    const enabled = panel.find('#jogak_enabled').prop('checked', settings.enabled === true);
    const text = panel.find('#jogak_text').val(typeof settings.text === 'string' ? settings.text : '');
    const position = panel.find('#jogak_position').val(settings.position);
    const depth = panel.find('#jogak_depth').val(normalizeDepth(settings.depth));
    const role = panel.find('#jogak_role').val(settings.role);
    position.val(position.val() ?? defaults.position);
    role.val(role.val() ?? defaults.role);
    $('#extensions_settings2').append(panel);

    function apply() {
        const { enabled, text, position, depth, role } = extension_settings[MODULE];
        setExtensionPrompt(MODULE, enabled && text.trim() ? text : '', position, depth, false, role);
    }

    function update() {
        const selectedPosition = Number(position.val());
        extension_settings[MODULE] = {
            enabled: enabled.prop('checked'),
            text: text.val(),
            position: selectedPosition,
            depth: depth.val() === '' ? (extension_settings[MODULE]?.depth ?? defaults.depth) : normalizeDepth(depth.val()),
            role: Number(role.val()),
        };
        depth.prop('disabled', selectedPosition !== positions.IN_CHAT);
        apply();
    }

    panel.on('input', 'textarea, input[type="number"]', () => {
        update();
        saveSettingsDebounced();
    });
    panel.on('change', 'select, input[type="checkbox"]', () => {
        update();
        saveSettingsDebounced();
    });
    depth.on('blur', () => depth.val(extension_settings[MODULE].depth));

    update();
    eventSource.on(event_types.CHAT_CHANGED, apply);
});
