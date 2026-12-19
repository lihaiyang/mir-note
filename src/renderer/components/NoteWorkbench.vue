<template>
  <div class="mn-root">
    <header class="mn-bar">
      <input
        ref="captureEl"
        v-model="capture"
        class="mn-field mn-capture"
        type="text"
        placeholder="记一笔…（回车即存）"
        @keydown.enter="quickCapture"
      />
      <input
        v-model="query"
        class="mn-field mn-search"
        type="text"
        placeholder="搜索（含剪藏）"
        @keydown.enter="runSearch"
        @input="onQueryInput"
      />
      <button class="mn-plus" type="button" title="新建笔记" @click="startNew">＋</button>
    </header>

    <div class="mn-body">
      <aside class="mn-side">
        <nav class="mn-tabs">
          <button
            v-for="t in TABS"
            :key="t.id"
            type="button"
            class="mn-tab"
            :class="{ on: tab === t.id }"
            @click="switchTab(t.id)"
          >
            {{ t.label }}
          </button>
        </nav>

        <div v-if="searchMode" class="mn-filter-line">
          搜索「{{ lastQuery }}」· {{ searchResults.length }} 条
          <button class="mn-link" type="button" @click="clearSearch">清除</button>
        </div>
        <div v-else-if="tags.length" class="mn-filter-line">
          <select v-model="tagFilter" class="mn-select" @change="reload">
            <option value="">全部标签</option>
            <option v-for="t in tags" :key="t.tag" :value="t.tag">#{{ t.tag }} ({{ t.count }})</option>
          </select>
        </div>

        <ul class="mn-list">
          <li
            v-for="item in listItems"
            :key="item.key"
            class="mn-item"
            :class="{ on: item.key === activeKey }"
            @click="openItem(item)"
          >
            <span class="mn-item-title">{{ item.title || '未命名' }}</span>
            <span class="mn-item-time">{{ item.time }}</span>
          </li>
          <li v-if="!listItems.length" class="mn-empty">{{ emptyHint }}</li>
        </ul>
      </aside>

      <section class="mn-detail">
        <div v-if="conflict" class="mn-conflict">
          <span>Mirai 刚改过这一条：</span>
          <button class="mn-link" type="button" @click="reloadLatest">查看最新</button>
          <button class="mn-link" type="button" @click="forceSave">覆盖</button>
          <button class="mn-link" type="button" @click="reloadLatest">放弃</button>
        </div>

        <div v-if="mode === 'none'" class="mn-placeholder">
          点击左侧条目查看。<br />
          在上方输入框里写一句，回车即存一笔。
        </div>

        <!-- read-only clip -->
        <div v-else-if="mode === 'clip'" class="mn-detail-inner">
          <h2 class="mn-detail-title">{{ clip.title || '剪藏' }}</h2>
          <div class="mn-meta">
            剪藏 · 只读<span v-if="clip.clippedAt"> · {{ shortTime(clip.clippedAt) }}</span>
            <span v-if="clip.tags && clip.tags.length"> · {{ clip.tags.map((t) => '#' + t).join(' ') }}</span>
          </div>
          <button v-if="clip.url" class="mn-link mn-clip-url" type="button" @click="openUrl(clip.url)">
            {{ clip.url }}
          </button>
          <p class="mn-clip-snippet">{{ clip.snippet }}</p>
          <div class="mn-hint">剪藏文件为只读，仅在检索时纳入。</div>
        </div>

        <!-- editor: new note or editing existing -->
        <div v-else-if="mode === 'new' || mode === 'edit'" class="mn-detail-inner">
          <input v-model="draft.title" class="mn-detail-title-input" placeholder="标题" @keydown.meta.s.prevent="save" @keydown.ctrl.s.prevent="save" />
          <input v-model="draft.tags" class="mn-field mn-tags-input" placeholder="标签（逗号分隔）" @keydown.meta.s.prevent="save" @keydown.ctrl.s.prevent="save" />
          <textarea
            ref="bodyEl"
            v-model="draft.body"
            class="mn-editor"
            placeholder="正文（Markdown）… ⌘S 保存"
            @keydown.meta.s.prevent="save"
            @keydown.ctrl.s.prevent="save"
            @blur="onEditorBlur"
          />
          <div class="mn-edit-actions">
            <span class="mn-hint">{{ saving ? '保存中…' : '⌘S 或失焦保存' }}</span>
            <button v-if="mode === 'edit'" class="mn-link" type="button" @click="cancelEdit">取消</button>
          </div>
        </div>

        <!-- trashed note: read-only + restore -->
        <div v-else-if="mode === 'trash'" class="mn-detail-inner">
          <h2 class="mn-detail-title">{{ active?.title || '未命名' }}</h2>
          <div class="mn-meta">
            已删除<span v-if="active?.deletedAt"> · {{ shortTime(active.deletedAt) }}</span>
            <span v-if="active?.tags && active.tags.length"> · {{ active.tags.map((t) => '#' + t).join(' ') }}</span>
          </div>
          <div class="mn-preview" v-html="renderedBody" />
          <div class="mn-edit-actions">
            <button class="mn-link" type="button" @click="restoreActive">恢复这条笔记</button>
          </div>
        </div>

        <!-- preview -->
        <div v-else class="mn-detail-inner">
          <h2 class="mn-detail-title">{{ active?.title || '未命名' }}</h2>
          <div class="mn-meta">
            {{ active?.createdBy === 'user' ? '我记的' : 'Mirai 记的' }}
            <span v-if="active?.updatedAt"> · {{ shortTime(active.updatedAt) }}</span>
            <span> · rev {{ active?.rev }}</span>
            <span v-if="active?.tags && active.tags.length"> · {{ active.tags.map((t) => '#' + t).join(' ') }}</span>
            <span v-if="active?.source"> · {{ active.source }}</span>
          </div>
          <div class="mn-preview" title="点击正文即可编辑" @click="startEdit" v-html="renderedBody" />
          <div class="mn-edit-actions">
            <button class="mn-link" type="button" @click="startEdit">编辑</button>
            <button class="mn-link" type="button" @click="appendBoxOpen = !appendBoxOpen">追加</button>
            <template v-if="!confirmDelete">
              <button class="mn-link mn-danger" type="button" @click="confirmDelete = true">删除</button>
            </template>
            <template v-else>
              <button class="mn-link mn-danger" type="button" @click="removeActive">确认删除</button>
              <button class="mn-link" type="button" @click="confirmDelete = false">取消</button>
            </template>
          </div>
          <div v-if="appendBoxOpen" class="mn-append">
            <input
              v-model="appendText"
              class="mn-field"
              type="text"
              placeholder="追加一条时间线条目，回车保存"
              @keydown.enter="appendActive"
            />
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { invoke, notify, openExternal } from '../api';
import { renderMarkdown } from '../../shared/markdown.js';

const TABS = [
  { id: 'all', label: '全部' },
  { id: 'user', label: '我记的' },
  { id: 'mirai', label: 'Mirai 记的' },
  { id: 'trash', label: '归档' }
];

const captureEl = ref(null);
const bodyEl = ref(null);

const capture = ref('');
const query = ref('');
const lastQuery = ref('');
const searchMode = ref(false);
const searchResults = ref([]);
const onQueryInput = () => {
  if (!query.value.trim() && searchMode.value) clearSearch();
};

const tab = ref('all');
const tagFilter = ref('');
const tags = ref([]);
const notes = ref([]);

const activeKey = ref(null);
const mode = ref('none');
const active = ref(null);
const clip = ref(null);
const draft = ref({ title: '', body: '', tags: '' });
const conflict = ref(null);
const saving = ref(false);
const confirmDelete = ref(false);
const appendBoxOpen = ref(false);
const appendText = ref('');

const listItems = computed(() => {
  if (searchMode.value) {
    return searchResults.value.map((item) => ({
      key: item.source === 'clip' ? `clip:${item.file}` : item.id,
      id: item.source === 'clip' ? null : item.id,
      source: item.source === 'clip' ? 'clip' : 'vault',
      raw: item,
      title: item.title,
      time: item.source === 'clip' ? '剪藏' : relTime(item.updatedAt)
    }));
  }
  return notes.value.map((note) => ({
    key: note.id,
    id: note.id,
    source: 'vault',
    raw: note,
    title: note.title,
    time: relTime(note.updatedAt)
  }));
});

const emptyHint = computed(() => {
  if (searchMode.value) return '没有命中';
  if (tab.value === 'trash') return '归档是空的';
  if (tagFilter.value) return `没有 #${tagFilter.value} 的笔记`;
  return '还没有笔记';
});

const renderedBody = computed(() => renderMarkdown(active.value?.body || ''));

function relTime(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diff = Date.now() - ts;
  if (diff < 0) return shortTime(iso);
  const minute = 60 * 1000;
  if (diff < minute) return '刚刚';
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  if (diff < 30 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))} 天前`;
  return shortTime(iso);
}

function shortTime(iso) {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return String(iso || '');
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function openUrl(url) {
  openExternal(url);
}

// ------------------------------------------------------------------ loading

async function reload() {
  if (searchMode.value) return runSearch();
  try {
    const res = await invoke('note:list', {
      trash: tab.value === 'trash',
      createdBy: tab.value === 'user' ? 'user' : tab.value === 'mirai' ? 'mirai' : undefined,
      tag: tagFilter.value || undefined,
      limit: 200
    });
    notes.value = res?.notes || [];
    if (Array.isArray(res?.tags)) tags.value = res.tags;
  } catch (err) {
    notify(err?.message || '加载笔记失败', 'error');
  }
}

async function runSearch() {
  const q = query.value.trim();
  if (!q) {
    clearSearch();
    return;
  }
  lastQuery.value = q;
  searchMode.value = true;
  try {
    const res = await invoke('note:search', { query: q, limit: 30 });
    searchResults.value = res?.results || [];
  } catch (err) {
    notify(err?.message || '搜索失败', 'error');
  }
}

function clearSearch() {
  searchMode.value = false;
  searchResults.value = [];
  query.value = '';
  lastQuery.value = '';
  reload();
}

function switchTab(id) {
  tab.value = id;
  clearSearchStateOnly();
  reload();
}

function clearSearchStateOnly() {
  searchMode.value = false;
  searchResults.value = [];
  query.value = '';
}

async function openItem(item) {
  activeKey.value = item.key;
  conflict.value = null;
  confirmDelete.value = false;
  appendBoxOpen.value = false;
  if (item.source === 'clip') {
    clip.value = item.raw;
    active.value = null;
    mode.value = 'clip';
    return;
  }
  if (tab.value === 'trash') {
    active.value = item.raw;
    mode.value = 'trash';
    return;
  }
  await loadNote(item.id);
}

async function loadNote(id) {
  try {
    const res = await invoke('note:get', id);
    active.value = res?.note || null;
    activeKey.value = id;
    mode.value = 'view';
  } catch (err) {
    notify(err?.message || '读取失败', 'error');
    active.value = null;
    mode.value = 'none';
  }
}

// ------------------------------------------------------------------ editing

function startNew() {
  conflict.value = null;
  active.value = null;
  activeKey.value = null;
  draft.value = { title: '', body: '', tags: '' };
  mode.value = 'new';
  nextTick(() => bodyEl.value?.focus());
}

function startEdit() {
  if (!active.value) return;
  conflict.value = null;
  draft.value = {
    title: active.value.title || '',
    body: active.value.body || '',
    tags: (active.value.tags || []).join(', ')
  };
  mode.value = 'edit';
  nextTick(() => bodyEl.value?.focus());
}

function cancelEdit() {
  conflict.value = null;
  mode.value = active.value ? 'view' : 'none';
}

function parseTags(text) {
  return String(text || '')
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

async function save(forceRev) {
  if (saving.value) return;
  if (mode.value === 'new' && !draft.value.title.trim() && !draft.value.body.trim()) {
    mode.value = 'none';
    return;
  }
  saving.value = true;
  try {
    const payload = {
      title: draft.value.title,
      body: draft.value.body,
      tags: parseTags(draft.value.tags)
    };
    if (mode.value === 'edit' && active.value) {
      payload.id = active.value.id;
      payload.rev = forceRev ?? active.value.rev;
    } else {
      payload.createdBy = 'user';
    }
    const res = await invoke('note:save', payload);
    if (res?.conflict) {
      conflict.value = res.current;
      return;
    }
    conflict.value = null;
    active.value = res?.note || null;
    activeKey.value = res?.note?.id || null;
    mode.value = 'view';
    await reload();
    if (res?.redacted) notify('已自动擦除疑似密钥内容', 'info');
  } catch (err) {
    notify(err?.message || '保存失败', 'error');
  } finally {
    saving.value = false;
  }
}

function onEditorBlur() {
  if (mode.value !== 'edit') return;
  const changed =
    draft.value.title !== (active.value?.title || '') ||
    draft.value.body !== (active.value?.body || '') ||
    draft.value.tags !== (active.value?.tags || []).join(', ');
  if (changed) save();
}

function forceSave() {
  if (!conflict.value) return;
  save(conflict.value.rev);
}

async function reloadLatest() {
  const id = conflict.value?.id || active.value?.id;
  conflict.value = null;
  if (!id) return;
  await loadNote(id);
}

async function removeActive() {
  const id = active.value?.id;
  if (!id) return;
  try {
    await invoke('note:delete', id);
    active.value = null;
    activeKey.value = null;
    mode.value = 'none';
    confirmDelete.value = false;
    await reload();
  } catch (err) {
    notify(err?.message || '删除失败', 'error');
  }
}

async function restoreItem(id) {
  try {
    await invoke('note:restore', id);
    await reload();
  } catch (err) {
    notify(err?.message || '恢复失败', 'error');
  }
}

function restoreActive() {
  const id = active.value?.id;
  if (!id) return;
  active.value = null;
  activeKey.value = null;
  mode.value = 'none';
  restoreItem(id);
}

async function appendActive() {
  const text = appendText.value.trim();
  const id = active.value?.id;
  if (!text || !id) return;
  try {
    const res = await invoke('note:append', { id, text });
    appendText.value = '';
    appendBoxOpen.value = false;
    if (res?.note) {
      await loadNote(id);
      await reload();
    }
  } catch (err) {
    notify(err?.message || '追加失败', 'error');
  }
}

// ------------------------------------------------------------------ quick capture

async function quickCapture() {
  const text = capture.value.trim();
  if (!text) return;
  const firstLine = text.split('\n')[0].trim();
  const title = firstLine.slice(0, 80);
  const body = text.length > title.length ? text : '';
  try {
    const res = await invoke('note:save', { title, body, tags: [], createdBy: 'user' });
    capture.value = '';
    await reload();
    if (res?.note?.id) await loadNote(res.note.id);
    if (res?.redacted) notify('已自动擦除疑似密钥内容', 'info');
  } catch (err) {
    notify(err?.message || '保存失败', 'error');
  }
}

// ------------------------------------------------------------------ lifecycle

function onQuickCaptureEvent() {
  nextTick(() => captureEl.value?.focus());
}

onMounted(async () => {
  window.addEventListener('mir-note:quick-capture', onQuickCaptureEvent);
  await reload();
  nextTick(() => captureEl.value?.focus());
});

onUnmounted(() => {
  window.removeEventListener('mir-note:quick-capture', onQuickCaptureEvent);
});

defineExpose({ reload, restoreItem, restoreActive });
</script>
