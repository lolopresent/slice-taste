import {
    saveSettingsDebounced,
    eventSource,
    event_types,
    main_api,
} from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';
import * as openai from '../../../openai.js';

const { oai_settings } = openai;
// 조각프롬 자동삽입 v3.2.1 (변경 내역은 CHANGELOG.md)
const VERSION = '3.2.1';
const MODULE = 'jogak_prom';
const PREFIX = 'jogak_prom_';
const START = '__start__';
const END = '__end__';
const ROLES = ['system', 'user', 'assistant'];
let injectedOrder;

/* ---------- 유틸 ---------- */

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function on(evt, fn) {
    if (evt) eventSource.on(evt, fn);
}

function S() {
    return extension_settings[MODULE];
}

function currentPreset() {
    return (
        oai_settings.preset_settings_openai ||
        $('#settings_preset_openai option:selected').text() ||
        '(이름 없음)'
    );
}

function promptName(identifier) {
    const p = (oai_settings.prompts || []).find((x) => x.identifier === identifier);
    return p?.name || identifier;
}

function baseOrder() {
    if (main_api !== 'openai') return null;
    const manager = openai.promptManager;
    return manager?.getPromptOrderForCharacter(manager.activeCharacter) ?? null;
}

function newItem() {
    return {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: '새 조각프롬',
        enabled: true,
        text: '',
        role: 'system',
        collapsed: false,
    };
}

function getPlacement(itemId) {
    return (
        S().placements[currentPreset()]?.[itemId] || {
            anchor: END,
            anchorName: '',
            where: 'after',
        }
    );
}

function setPlacement(itemId, patch) {
    const preset = currentPreset();
    const cur = getPlacement(itemId);
    const placements = Object.hasOwn(S().placements, preset) ? S().placements[preset] : {};
    S().placements = { ...S().placements, [preset]: { ...placements, [itemId]: { ...cur, ...patch } } };
}

/* ---------- 순서 계산 ---------- */

function isOurs(entry) {
    return String(entry?.identifier ?? '').startsWith(PREFIX);
}

function activeItems() {
    return S().items.filter((it) => it.enabled && String(it.text ?? '').trim());
}

function resolveAnchorId(out, pl) {
    if (pl.anchor === START || pl.anchor === END) return pl.anchor;
    if (out.some((e) => e.identifier === pl.anchor)) return pl.anchor;
    if (pl.anchorName) {
        const matches = out.filter((e) => promptName(e.identifier) === pl.anchorName);
        if (matches.length === 1) return matches[0].identifier;
    }
    return null;
}

function buildList(list, items) {
    // 원본 항목 객체를 그대로 유지 (복제본으로 바꿔치기하지 않음)
    const out = list.filter((e) => !isOurs(e));

    const groups = new Map();
    const inserted = [];
    const skipped = [];
    for (const it of items) {
        const pl = getPlacement(it.id);
        const anchorId = resolveAnchorId(out, pl);
        if (anchorId === null) {
            skipped.push(it);
            continue;
        }
        inserted.push(it);
        const where = anchorId === START || anchorId === END ? 'after' : pl.where;
        const key = `${anchorId}|${where === 'before' ? 'before' : 'after'}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(it.id);
    }

    for (const [key, ids] of groups) {
        const cut = key.lastIndexOf('|');
        const anchorId = key.slice(0, cut);
        const where = key.slice(cut + 1);
        let idx;
        if (anchorId === START) idx = 0;
        else if (anchorId === END) idx = out.length;
        else {
            idx = out.findIndex((e) => e.identifier === anchorId);
            if (idx < 0) idx = out.length;
            else if (where === 'after') idx += 1;
        }
        out.splice(idx, 0, ...ids.map((id) => ({ identifier: PREFIX + id, enabled: true })));
    }
    return { order: out, inserted, skipped };
}

/* ---------- 주입 / 제거 (메모리 상에서만, 프리셋 파일은 건드리지 않음) ---------- */

function removeOurs(arr) {
    if (!Array.isArray(arr)) return;
    for (let i = arr.length - 1; i >= 0; i--) {
        if (isOurs(arr[i])) arr.splice(i, 1);
    }
}

// 주입한 항목을 모두 제거. 생성이 중간에 끊겨 정리 이벤트가 안 온 경우나
// 이전 버전에서 설정/프리셋에 남은 찌꺼기까지 모든 캐릭터의 순서 목록에서 청소한다.
function strip() {
    removeOurs(oai_settings.prompts);
    removeOurs(injectedOrder);
    injectedOrder = undefined;
    if (Array.isArray(oai_settings.prompt_order)) {
        for (const list of oai_settings.prompt_order) removeOurs(list?.order);
    }
}

function inject() {
    strip();
    if (main_api !== 'openai') return;
    try {
        doInject();
    } catch (err) {
        console.error('[조각프롬] 주입 실패, 이번 생성은 조각프롬 없이 진행합니다.', err);
        strip();
    }
}

function doInject() {
    const items = activeItems();
    const order = baseOrder();
    if (!items.length || !order?.length || !Array.isArray(oai_settings.prompts)) return;
    const built = buildList(order, items);

    for (const it of built.inserted) {
        oai_settings.prompts.push({
            identifier: PREFIX + it.id,
            name: it.name || '조각프롬',
            role: ROLES.includes(it.role) ? it.role : 'system',
            content: String(it.text),
            system_prompt: false,
            marker: false,
            injection_position: 0,
            injection_depth: 4,
            injection_order: 100,
            forbid_overrides: false,
        });
    }
    order.splice(0, order.length, ...built.order);
    injectedOrder = order;
}

/* ---------- 스타일 ---------- */

function injectStyle() {
    if ($('#jogak_style').length) return;
    $('head').append(`
    <style id="jogak_style">
        .jg-wrap{display:flex;flex-direction:column;gap:10px;padding:6px 0}
        .jg-meta{font-size:12px;opacity:.85;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
        .jg-pill{padding:2px 10px;border-radius:999px;border:1px solid var(--SmartThemeBorderColor);background:rgba(0,0,0,.25);font-weight:600;word-break:break-all}
        .jg-toolbar{display:flex;gap:6px;flex-wrap:wrap}
        .jg-btn{flex:1 1 auto;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;border-radius:8px;border:1px solid var(--SmartThemeBorderColor);background:transparent;color:inherit;cursor:pointer;white-space:nowrap;font-size:13px;width:auto;min-width:0;transition:background .15s,border-color .15s}
        .jg-btn:hover{background:rgba(255,255,255,.1)}
        .jg-btn:disabled{opacity:.45;cursor:default}
        .jg-btn.primary{border-color:var(--SmartThemeQuoteColor,#4a90e2);font-weight:600}
        .jg-card{border:1px solid var(--SmartThemeBorderColor);border-radius:12px;background:rgba(0,0,0,.22);overflow:hidden}
        .jg-card-head{display:flex;align-items:center;gap:8px;padding:8px 10px}
        .jg-card.off .jg-name{opacity:.5}
        .jg-name{flex:1;min-width:0;font-weight:600}
        .jg-chev{cursor:pointer;opacity:.7;width:20px;text-align:center;transition:transform .15s;flex:none}
        .jg-card.jg-collapsed .jg-chev{transform:rotate(-90deg)}
        .jg-card.jg-collapsed .jg-card-body{display:none}
        .jg-card-body{padding:0 10px 10px;display:flex;flex-direction:column;gap:8px}
        .jg-card-body textarea{width:100%;box-sizing:border-box;resize:vertical;min-height:90px;margin:0}
        .jg-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
        .jg-field{display:flex;flex-direction:column;gap:3px;min-width:0}
        .jg-field.full{grid-column:1 / -1}
        .jg-position-actions{grid-column:1 / -1}
        .jg-label{font-size:11px;opacity:.7;letter-spacing:.02em}
        .jg-field select{width:100%;margin:0}
        .jg-icon-btn{cursor:pointer;opacity:.6;padding:5px 7px;border-radius:6px;flex:none}
        .jg-icon-btn:hover{opacity:1;background:rgba(255,80,80,.2)}
        .jg-switch{position:relative;display:inline-block;width:34px;height:20px;flex:none;margin:0}
        .jg-switch input{opacity:0;width:0;height:0;position:absolute}
        .jg-slider{position:absolute;inset:0;border-radius:999px;background:rgba(128,128,128,.45);transition:background .15s;cursor:pointer}
        .jg-slider::before{content:"";position:absolute;width:14px;height:14px;left:3px;top:3px;border-radius:50%;background:#fff;transition:transform .15s}
        .jg-switch input:checked + .jg-slider{background:var(--SmartThemeQuoteColor,#4a90e2)}
        .jg-switch input:checked + .jg-slider::before{transform:translateX(14px)}
        .jg-empty{text-align:center;opacity:.65;font-size:13px;padding:16px;border:1px dashed var(--SmartThemeBorderColor);border-radius:12px}
        .jg-preview{display:none;font-family:monospace;font-size:12px;border:1px solid var(--SmartThemeBorderColor);border-radius:10px;padding:8px;max-height:260px;overflow:auto;background:rgba(0,0,0,.25)}
        .jg-preview div{padding:1px 6px;border-radius:4px;white-space:nowrap}
        .jg-preview .ins{background:rgba(120,200,120,.22);font-weight:600}
        .jg-preview .dim{opacity:.5}
        @media (max-width:480px){.jg-grid{grid-template-columns:1fr}.jg-btn{padding:7px 8px}}
    </style>`);
}

/* ---------- UI ---------- */

function anchorOptionsHtml(order, selected) {
    const opt = (value, label, name = '') =>
        `<option value="${esc(value)}" data-name="${esc(name)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`;
    const parts = [opt(START, '⏫ 맨 처음')];
    if (selected === null) parts.unshift('<option value="" disabled selected>기준 항목을 찾을 수 없음</option>');
    for (const e of order) {
        const nm = promptName(e.identifier);
        parts.push(opt(e.identifier, nm + (e.enabled === false ? ' (꺼짐)' : ''), nm));
    }
    parts.push(opt(END, '⏬ 맨 끝'));
    return parts.join('');
}

function itemHtml(it) {
    const pl = getPlacement(it.id);
    const order = (baseOrder() ?? []).filter((e) => !isOurs(e));
    const resolved = resolveAnchorId(order, pl);
    const whereDisabled = resolved === null || resolved === START || resolved === END;
    const roleOpt = (r) => `<option value="${r}" ${it.role === r ? 'selected' : ''}>${r}</option>`;
    const presets = it.positionPresets || [];
    const positionOptions = presets.map(({ name }, index) =>
        `<option value="${index}">${esc(name)}</option>`).join('');
    return `
    <div class="jg-card ${it.collapsed ? 'jg-collapsed' : ''} ${it.enabled ? '' : 'off'}" data-id="${esc(it.id)}">
        <div class="jg-card-head">
            <div class="jg-chev" title="접기/펼치기"><i class="fa-solid fa-chevron-down"></i></div>
            <input type="text" class="text_pole jg-name" data-field="name" value="${esc(it.name)}" placeholder="이름">
            <label class="jg-switch" title="사용">
                <input type="checkbox" data-field="enabled" ${it.enabled ? 'checked' : ''}>
                <span class="jg-slider"></span>
            </label>
            <div class="jg-icon-btn jg-del" title="삭제"><i class="fa-solid fa-trash"></i></div>
        </div>
        <div class="jg-card-body">
            <textarea class="text_pole" data-field="text" rows="5" placeholder="조각프롬 내용">${esc(it.text)}</textarea>
            <div class="jg-grid">
                <div class="jg-field">
                    <span class="jg-label">역할</span>
                    <select class="text_pole" data-field="role">${roleOpt('system')}${roleOpt('user')}${roleOpt('assistant')}</select>
                </div>
                <div class="jg-field">
                    <span class="jg-label">기준 항목의</span>
                    <select class="text_pole" data-field="where" ${whereDisabled ? 'disabled' : ''}>
                        <option value="before" ${pl.where === 'before' ? 'selected' : ''}>위 (앞)</option>
                        <option value="after" ${pl.where !== 'before' ? 'selected' : ''}>아래 (뒤)</option>
                    </select>
                </div>
                <div class="jg-field full">
                    <span class="jg-label">위치 기준 항목 (현재 프리셋)</span>
                    <select class="text_pole" data-field="anchor" ${order.length ? '' : 'disabled'}>${anchorOptionsHtml(order, resolved)}</select>
                </div>
                <label class="jg-field full">
                    <span class="jg-label">저장한 위치 프리셋</span>
                    <select class="text_pole jg-position-preset">
                        <option value="">${presets.length ? '위치 프리셋 선택' : '저장한 위치 없음'}</option>
                        ${positionOptions}
                    </select>
                </label>
                <div class="jg-toolbar jg-position-actions">
                    <button type="button" class="jg-btn" data-position-action="save">현재 위치 저장</button>
                    <button type="button" class="jg-btn" data-position-action="apply" disabled>적용</button>
                    <button type="button" class="jg-btn" data-position-action="delete" disabled>프리셋 삭제</button>
                </div>
            </div>
        </div>
    </div>`;
}

function renderList() {
    $('#jogak_preset_name').text(currentPreset());
    const items = S().items;
    $('#jogak_list').html(
        items.length
            ? items.map(itemHtml).join('')
            : '<div class="jg-empty">아직 조각프롬이 없어요.<br>위의 “추가” 버튼을 눌러보세요.</div>',
    );
    refreshPreview();
}

function refreshPreview() {
    const $out = $('#jogak_preview_out');
    if ($out.is(':visible')) $out.html(previewHtml() || '<div>프롬프트 목록을 읽지 못했어요.</div>');
}

function previewHtml() {
    const items = activeItems();
    const order = baseOrder();
    if (!order?.length) return '';
    const built = buildList(order, items);
    const rows = built.order
        .map((e, i) => {
            const n = String(i + 1).padStart(2, '\u00a0');
            if (isOurs(e)) {
                const it = S().items.find((x) => PREFIX + x.id === e.identifier);
                return `<div class="ins">${n}. ▶ ${esc(it?.name || '조각프롬')}</div>`;
            }
            const off = e.enabled === false;
            return `<div class="${off ? 'dim' : ''}">${n}. ${esc(promptName(e.identifier))}${off ? ' (꺼짐)' : ''}</div>`;
        })
        .join('');
    const skipped = built.skipped.map((it) =>
        `<div class="dim">${esc(it.name || '조각프롬')} · 기준 항목을 찾을 수 없어 건너뜀</div>`).join('');
    return rows + skipped;
}

function buildUI() {
    injectStyle();
    const html = `
    <div class="jogak-prom-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header" id="jogak_header">
                <b>조각프롬 자동삽입</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="jg-wrap">
                    <div class="jg-meta">v${VERSION} · Chat Completion 전용 · 현재 프리셋 <span class="jg-pill" id="jogak_preset_name"></span></div>
                    <div class="jg-toolbar">
                        <div class="jg-btn primary" id="jogak_add"><i class="fa-solid fa-plus"></i> 추가</div>
                        <div class="jg-btn" id="jogak_refresh"><i class="fa-solid fa-rotate"></i> 새로고침</div>
                        <div class="jg-btn" id="jogak_preview"><i class="fa-solid fa-list-ol"></i> 순서 미리보기</div>
                    </div>
                    <div class="jg-preview" id="jogak_preview_out"></div>
                    <div id="jogak_list"></div>
                </div>
            </div>
        </div>
    </div>`;
    $('#extensions_settings2').append(html);
    renderList();

    $('#jogak_header').on('click', () => setTimeout(renderList, 0));
    $('#jogak_refresh').on('click', renderList);

    $('#jogak_preview').on('click', () => {
        const $out = $('#jogak_preview_out');
        if ($out.is(':visible')) {
            $out.hide();
            return;
        }
        $out.html(
            previewHtml() ||
                '<div>프롬프트 목록을 읽지 못했어요. Chat Completion으로 연결돼 있는지 확인하세요.</div>',
        ).show();
    });

    $('#jogak_add').on('click', () => {
        S().items.push(newItem());
        saveSettingsDebounced();
        renderList();
    });

    $('#jogak_list').on('click', '.jg-chev', function () {
        const $card = $(this).closest('.jg-card');
        const it = S().items.find((x) => x.id === $card.attr('data-id'));
        if (!it) return;
        it.collapsed = !it.collapsed;
        $card.toggleClass('jg-collapsed', it.collapsed);
        saveSettingsDebounced();
    });

    $('#jogak_list').on('input change', '[data-field]', function () {
        const $card = $(this).closest('.jg-card');
        const id = $card.attr('data-id');
        const it = S().items.find((x) => x.id === id);
        if (!it) return;
        const f = $(this).attr('data-field');

        if (f === 'enabled') {
            it.enabled = this.checked;
            $card.toggleClass('off', !it.enabled);
        } else if (f === 'anchor') {
            setPlacement(id, {
                anchor: this.value,
                anchorName: $(this).find(':selected').attr('data-name') || '',
            });
            const fixed = this.value === START || this.value === END;
            $card.find('[data-field="where"]').prop('disabled', fixed);
        } else if (f === 'where') {
            setPlacement(id, { where: this.value });
        } else {
            it[f] = String(this.value);
        }
        saveSettingsDebounced();
        refreshPreview();
    });

    $('#jogak_list').on('change', '.jg-position-preset', function () {
        $(this).closest('.jg-card').find('[data-position-action="apply"], [data-position-action="delete"]')
            .prop('disabled', this.value === '');
    });

    $('#jogak_list').on('click', '[data-position-action]', function () {
        const $card = $(this).closest('.jg-card');
        const it = S().items.find((item) => item.id === $card.attr('data-id'));
        if (!it) return;

        const presets = it.positionPresets || [];
        const selection = $card.find('.jg-position-preset').val();
        let index = selection === '' ? -1 : Number(selection);
        const action = this.dataset.positionAction;

        if (action === 'save') {
            const placement = getPlacement(it.id);
            const order = (baseOrder() ?? []).filter((e) => !isOurs(e));
            if (!order.length || resolveAnchorId(order, placement) === null) {
                window.alert('현재 위치의 기준 항목을 확인한 뒤 저장해 주세요.');
                return;
            }
            const name = window.prompt('저장할 위치 프리셋 이름을 입력하세요.')?.trim().slice(0, 100);
            if (!name) return;
            index = presets.findIndex((preset) => preset.name === name);
            if (index >= 0 && !confirm(`“${name}” 위치 프리셋을 덮어쓸까요?`)) return;
            if (index < 0) index = presets.length;
            presets[index] = { name, placement: { ...placement } };
            it.positionPresets = presets;
        } else {
            const preset = presets[index];
            if (!preset) return;
            if (action === 'apply') {
                const order = (baseOrder() ?? []).filter((e) => !isOurs(e));
                if (!order.length || resolveAnchorId(order, preset.placement) === null) {
                    window.alert('현재 프롬프트 목록에서 저장된 기준 항목을 하나로 특정할 수 없어요.');
                    return;
                }
                setPlacement(it.id, { ...preset.placement });
            } else {
                if (!confirm(`“${preset.name}” 위치 프리셋을 삭제할까요?`)) return;
                presets.splice(index, 1);
                index = -1;
            }
        }

        saveSettingsDebounced();
        const $updated = $(itemHtml(it).trim());
        $card.replaceWith($updated);
        $updated.find('.jg-position-preset').val(index < 0 ? '' : String(index)).trigger('change').focus();
        refreshPreview();
    });

    $('#jogak_list').on('click', '.jg-del', function () {
        const id = $(this).closest('.jg-card').attr('data-id');
        const idx = S().items.findIndex((x) => x.id === id);
        if (idx < 0) return;
        if (!confirm(`"${S().items[idx].name || '이름 없음'}" 조각프롬을 삭제할까요?`)) return;
        S().items.splice(idx, 1);
        for (const map of Object.values(S().placements)) {
            if (map && typeof map === 'object') delete map[id];
        }
        saveSettingsDebounced();
        renderList();
    });
}

/* ---------- 초기화 ---------- */

function sanitizeItem(raw, seen) {
    if (!raw || typeof raw !== 'object') return null;
    const it = { ...newItem(), ...raw };
    it.id = String(raw.id ?? '');
    if (!it.id || seen.has(it.id)) it.id = newItem().id;
    seen.add(it.id);
    it.name = String(it.name ?? '');
    it.text = String(it.text ?? '');
    it.enabled = it.enabled !== false;
    it.collapsed = it.collapsed === true;
    if (!ROLES.includes(it.role)) it.role = 'system';
    it.positionPresets = Array.isArray(raw.positionPresets)
        ? raw.positionPresets.filter((p) => p && typeof p.name === 'string' && p.placement && typeof p.placement === 'object')
        : [];
    return it;
}

function loadSettings() {
    const saved = extension_settings[MODULE] && typeof extension_settings[MODULE] === 'object' ? extension_settings[MODULE] : {};
    const next = { items: [], placements: {}, ...saved };

    // v1.x(단일 텍스트) → v3 마이그레이션: 기존 텍스트를 첫 조각프롬으로 옮긴다 (기존 키는 롤백 대비 보존)
    if (!Array.isArray(saved.items) && typeof saved.text === 'string' && saved.text.trim()) {
        next.items = [{
            ...newItem(),
            name: '조각프롬 (이전 버전에서 가져옴)',
            enabled: saved.enabled !== false,
            text: saved.text,
            role: ROLES.includes(saved.role) ? saved.role : 'system',
        }];
    }

    const seen = new Set();
    next.items = (Array.isArray(next.items) ? next.items : []).map((x) => sanitizeItem(x, seen)).filter(Boolean);
    if (!next.placements || typeof next.placements !== 'object' || Array.isArray(next.placements)) next.placements = {};
    next.version = VERSION;
    extension_settings[MODULE] = next;
}

jQuery(() => {
    loadSettings();
    strip(); // 이전 버전이 설정에 남겼을 수 있는 찌꺼기 제거
    saveSettingsDebounced();

    buildUI();

    // 생성 직전에 넣고, 프롬프트가 조립되면 바로 뺀다.
    // GENERATION_STARTED는 슬래시 명령으로 생성이 취소돼도 발생해 정리 이벤트 없이 찌꺼기가 남으므로,
    // 명령 처리 이후에 발생하는 GENERATION_AFTER_COMMANDS를 우선 사용한다 (구버전 ST는 STARTED로 대체).
    on(event_types.GENERATION_AFTER_COMMANDS ?? event_types.GENERATION_STARTED, (type) => {
        if (type === 'quiet') return;
        inject();
    });
    on(event_types.CHAT_COMPLETION_PROMPT_READY, strip);
    on(event_types.GENERATION_ENDED, strip);
    on(event_types.GENERATION_STOPPED, strip);
    on(event_types.OAI_PRESET_CHANGED_BEFORE, strip);
    on(event_types.OAI_PRESET_CHANGED_AFTER, () => {
        strip(); // 찌꺼기가 저장된 프리셋을 불러온 경우 대비
        setTimeout(renderList, 0);
    });
    on(event_types.CHAT_CHANGED, () => {
        strip();
        setTimeout(renderList, 0);
    });
});
