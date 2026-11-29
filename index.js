import {
    saveSettingsDebounced,
    eventSource,
    event_types,
    main_api,
} from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';
import { oai_settings } from '../../../openai.js';

const MODULE = 'jogak_prom';
const PREFIX = 'jogak_prom_';
const START = '__start__';
const END = '__end__';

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

// 현재 프리셋의 프롬프트 순서 (가장 긴 order 기준)
function baseOrder() {
    const orders = oai_settings.prompt_order;
    if (!Array.isArray(orders) || !orders.length) return [];
    const best = orders.reduce((a, b) => ((b.order?.length || 0) > (a.order?.length || 0) ? b : a));
    return best.order || [];
}

function newItem() {
    return {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: '새 조각프롬',
        enabled: true,
        text: '',
        role: 'system',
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
    S().placements[preset] = S().placements[preset] || {};
    S().placements[preset][itemId] = { ...cur, ...patch };
}

/* ---------- 순서 계산 ---------- */

function activeItems() {
    return S().items.filter((it) => it.enabled && it.text.trim());
}

function resolveAnchorId(out, pl) {
    if (pl.anchor === START || pl.anchor === END) return pl.anchor;
    if (out.some((e) => e.identifier === pl.anchor)) return pl.anchor;
    if (pl.anchorName) {
        const hit = out.find((e) => promptName(e.identifier) === pl.anchorName);
        if (hit) return hit.identifier;
    }
    return null; // 못 찾음 → 맨 끝으로
}

// list(order 배열)에 조각프롬 항목을 끼워 넣은 새 배열을 돌려준다
function buildList(list, items) {
    const out = list
        .filter((e) => !String(e.identifier).startsWith(PREFIX))
        .map((e) => ({ ...e }));

    const groups = new Map();
    for (const it of items) {
        const pl = getPlacement(it.id);
        const anchorId = resolveAnchorId(out, pl);
        let key;
        if (anchorId === null) key = `${END}|after`;
        else if (anchorId === START || anchorId === END) key = `${anchorId}|after`;
        else key = `${anchorId}|${pl.where === 'before' ? 'before' : 'after'}`;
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
    return out;
}

/* ---------- 주입 / 제거 (메모리 상에서만, 프리셋 파일은 건드리지 않음) ---------- */

function strip() {
    const arr = oai_settings.prompts;
    if (Array.isArray(arr)) {
        for (let i = arr.length - 1; i >= 0; i--) {
            if (String(arr[i].identifier).startsWith(PREFIX)) arr.splice(i, 1);
        }
    }
    const orders = oai_settings.prompt_order;
    if (Array.isArray(orders)) {
        for (const entry of orders) {
            if (!Array.isArray(entry.order)) continue;
            for (let i = entry.order.length - 1; i >= 0; i--) {
                if (String(entry.order[i].identifier).startsWith(PREFIX)) entry.order.splice(i, 1);
            }
        }
    }
}

function inject() {
    if (main_api !== 'openai') return;
    strip();
    const items = activeItems();
    if (!items.length) return;
    if (!Array.isArray(oai_settings.prompts) || !Array.isArray(oai_settings.prompt_order)) return;

    for (const it of items) {
        oai_settings.prompts.push({
            identifier: PREFIX + it.id,
            name: it.name || '조각프롬',
            role: it.role || 'system',
            content: it.text,
            system_prompt: false,
            marker: false,
            injection_position: 0,
            injection_depth: 4,
            injection_order: 100,
            forbid_overrides: false,
        });
    }
    for (const entry of oai_settings.prompt_order) {
        if (!Array.isArray(entry.order)) continue;
        entry.order.splice(0, entry.order.length, ...buildList(entry.order, items));
    }
}

/* ---------- UI ---------- */

function anchorOptionsHtml(pl) {
    const order = baseOrder().filter((e) => !String(e.identifier).startsWith(PREFIX));
    const selected = resolveAnchorId(order, pl) ?? END;
    const opt = (value, label, name = '') =>
        `<option value="${esc(value)}" data-name="${esc(name)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`;
    const parts = [opt(START, '⏫ 맨 처음')];
    for (const e of order) {
        const nm = promptName(e.identifier);
        parts.push(opt(e.identifier, nm + (e.enabled === false ? ' (꺼짐)' : ''), nm));
    }
    parts.push(opt(END, '⏬ 맨 끝'));
    return parts.join('');
}

function itemHtml(it) {
    const pl = getPlacement(it.id);
    const order = baseOrder().filter((e) => !String(e.identifier).startsWith(PREFIX));
    const resolved = resolveAnchorId(order, pl) ?? END;
    const whereDisabled = resolved === START || resolved === END;
    const roleOpt = (r) => `<option value="${r}" ${it.role === r ? 'selected' : ''}>${r}</option>`;
    return `
    <div class="jogak-item" data-id="${it.id}" style="border:1px solid var(--SmartThemeBorderColor);border-radius:8px;padding:8px;margin:8px 0;">
        <div style="display:flex;gap:8px;align-items:center;">
            <input type="checkbox" data-field="enabled" ${it.enabled ? 'checked' : ''} title="사용">
            <input type="text" class="text_pole" data-field="name" value="${esc(it.name)}" placeholder="이름" style="flex:1;">
            <div class="menu_button jogak-del" title="삭제"><i class="fa-solid fa-trash"></i></div>
        </div>
        <textarea class="text_pole textarea_compact" data-field="text" rows="6" placeholder="조각프롬 내용">${esc(it.text)}</textarea>
        <label>역할</label>
        <select class="text_pole" data-field="role">${roleOpt('system')}${roleOpt('user')}${roleOpt('assistant')}</select>
        <label>위치 기준 항목 (현재 프리셋 기준)</label>
        <select class="text_pole" data-field="anchor">${anchorOptionsHtml(pl)}</select>
        <label>기준 항목의 어느 쪽?</label>
        <select class="text_pole" data-field="where" ${whereDisabled ? 'disabled' : ''}>
            <option value="before" ${pl.where === 'before' ? 'selected' : ''}>위 (앞)</option>
            <option value="after" ${pl.where !== 'before' ? 'selected' : ''}>아래 (뒤)</option>
        </select>
    </div>`;
}

function renderList() {
    $('#jogak_preset_name').text(currentPreset());
    $('#jogak_list').html(S().items.map(itemHtml).join(''));
}

function previewText() {
    const items = activeItems();
    const order = baseOrder().filter((e) => !String(e.identifier).startsWith(PREFIX));
    const built = buildList(order, items);
    return built
        .map((e, i) => {
            if (String(e.identifier).startsWith(PREFIX)) {
                const it = S().items.find((x) => PREFIX + x.id === e.identifier);
                return `${String(i + 1).padStart(2, ' ')}. ▶ [조각프롬] ${it?.name ?? ''}`;
            }
            const off = e.enabled === false ? ' (꺼짐)' : '';
            return `${String(i + 1).padStart(2, ' ')}.   ${promptName(e.identifier)}${off}`;
        })
        .join('\n');
}

function buildUI() {
    const html = `
    <div class="jogak-prom-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header" id="jogak_header">
                <b>조각프롬 자동삽입</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <small>Chat Completion 전용 · 현재 프리셋: <b id="jogak_preset_name"></b></small>
                <div style="display:flex;gap:8px;margin-top:6px;">
                    <div class="menu_button" id="jogak_add">+ 조각프롬 추가</div>
                    <div class="menu_button" id="jogak_refresh">목록 새로고침</div>
                    <div class="menu_button" id="jogak_preview">순서 미리보기</div>
                </div>
                <pre id="jogak_preview_out" style="display:none;white-space:pre-wrap;font-size:12px;margin-top:8px;"></pre>
                <div id="jogak_list"></div>
            </div>
        </div>
    </div>`;
    $('#extensions_settings2').append(html);
    renderList();

    $('#jogak_header').on('click', () => setTimeout(renderList, 0));
    $('#jogak_refresh').on('click', renderList);

    $('#jogak_preview').on('click', () => {
        const $out = $('#jogak_preview_out');
        $out.text(previewText() || '(프롬프트 목록을 읽지 못했어요. Chat Completion으로 연결돼 있는지 확인하세요)').toggle();
    });

    $('#jogak_add').on('click', () => {
        S().items.push(newItem());
        saveSettingsDebounced();
        renderList();
    });

    $('#jogak_list').on('input change', '[data-field]', function () {
        const $item = $(this).closest('.jogak-item');
        const id = $item.attr('data-id');
        const it = S().items.find((x) => x.id === id);
        if (!it) return;
        const f = $(this).attr('data-field');

        if (f === 'enabled') {
            it.enabled = this.checked;
        } else if (f === 'anchor') {
            setPlacement(id, {
                anchor: this.value,
                anchorName: $(this).find(':selected').attr('data-name') || '',
            });
            const fixed = this.value === START || this.value === END;
            $item.find('[data-field="where"]').prop('disabled', fixed);
        } else if (f === 'where') {
            setPlacement(id, { where: this.value });
        } else {
            it[f] = String(this.value);
        }
        saveSettingsDebounced();
    });

    $('#jogak_list').on('click', '.jogak-del', function () {
        const id = $(this).closest('.jogak-item').attr('data-id');
        const idx = S().items.findIndex((x) => x.id === id);
        if (idx < 0) return;
        if (!confirm(`"${S().items[idx].name || '이름 없음'}" 조각프롬을 삭제할까요?`)) return;
        S().items.splice(idx, 1);
        for (const preset of Object.keys(S().placements)) delete S().placements[preset][id];
        saveSettingsDebounced();
        renderList();
    });
}

/* ---------- 초기화 ---------- */

jQuery(() => {
    const saved = extension_settings[MODULE] || {};
    extension_settings[MODULE] = { items: [], placements: {}, ...saved };
    if (!Array.isArray(S().items)) S().items = [];
    if (!S().placements || typeof S().placements !== 'object') S().placements = {};

    buildUI();

    // 생성 직전에 넣고, 프롬프트가 조립되면 바로 뺀다
    on(event_types.GENERATION_STARTED, (type) => {
        if (type === 'quiet') return;
        inject();
    });
    on(event_types.CHAT_COMPLETION_PROMPT_READY, strip);
    on(event_types.GENERATION_ENDED, strip);
    on(event_types.GENERATION_STOPPED, strip);
    on(event_types.OAI_PRESET_CHANGED_BEFORE, strip);
    on(event_types.OAI_PRESET_CHANGED_AFTER, () => setTimeout(renderList, 0));
});
