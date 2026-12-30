import { getDueReviewCount } from '../db.js';
import { CAN_READ } from '../edition.js';
import { icon } from '../icons.js';
import { getTheme, onThemeChange, toggleTheme } from '../theme.js';
import { openAddVideoModal } from './addVideoModal.js';

/**
 * Render the shared flat ink-on-paper top navigation bar for Library, Review, and Stats & Settings.
 */
export function renderAppHeader(activeTab, { onNavigate }) {
  const themeIcon = () => (getTheme() === 'dark' ? icon('sun', 18) : icon('moon', 18));
  const themeLabel = () =>
    getTheme() === 'dark' ? 'Switch to light paper' : 'Switch to dark paper';

  const html = `
    <header class="app-header">
      <div class="header-left-group">
        <a href="#/" class="brand brand-link" data-nav="#/">
          <div class="brand-seal" aria-hidden="true" lang="zh-CN">剧</div>
          <div class="brand-text">
            <span class="brand-title">Dramaclip</span>
            <span class="brand-sub">Mandarin Study Notebook</span>
          </div>
        </a>

        <nav class="main-nav" aria-label="Primary navigation">
          ${
            CAN_READ
              ? `<button
            type="button"
            id="nav-add-btn"
            class="nav-add-btn"
            aria-label="Add new series"
            title="Add a YouTube episode to your notebook"
          >
            ${icon('plus', 15)}
            <span>Add<span class="nav-add-long"> new series</span></span>
          </button>`
              : ''
          }
          <button
            type="button"
            class="nav-tab ${activeTab === 'home' ? 'is-active' : ''}"
            data-nav="#/"
            aria-current="${activeTab === 'home' ? 'page' : 'false'}"
          >
            <span>Library</span>
          </button>
          <button
            type="button"
            class="nav-tab ${activeTab === 'review' ? 'is-active' : ''}"
            data-nav="#/review"
            aria-current="${activeTab === 'review' ? 'page' : 'false'}"
          >
            <span>Review</span>
            <span id="nav-due-count" class="nav-due-count" aria-label="Reviews due: 0" hidden>0</span>
          </button>
          <button
            type="button"
            class="nav-tab ${activeTab === 'settings' ? 'is-active' : ''}"
            data-nav="#/settings"
            aria-current="${activeTab === 'settings' ? 'page' : 'false'}"
          >
            <span>Stats &amp; Settings</span>
          </button>
        </nav>
      </div>

      <div class="header-actions">
        <button
          type="button"
          id="theme-toggle-btn"
          class="icon-btn"
          aria-label="${themeLabel()}"
          title="${themeLabel()}"
        >
          ${themeIcon()}
        </button>
      </div>
    </header>
  `;

  function bind(rootEl) {
    const themeBtn = rootEl.querySelector('#theme-toggle-btn');
    const dueEl = rootEl.querySelector('#nav-due-count');
    const addBtn = rootEl.querySelector('#nav-add-btn');
    let addModal = null;

    addBtn?.addEventListener('click', () => {
      addModal = openAddVideoModal({
        onAdded: (videoId) => {
          addModal = null;
          onNavigate?.(`#/video/${videoId}/analyze`);
        },
        onClose: () => {
          addModal = null;
        },
      });
    });

    const unsubTheme = onThemeChange(() => {
      if (!themeBtn) return;
      const label = themeLabel();
      themeBtn.innerHTML = themeIcon();
      themeBtn.setAttribute('aria-label', label);
      themeBtn.title = label;
    });

    themeBtn?.addEventListener('click', () => {
      toggleTheme();
    });

    rootEl.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const target = el.dataset.nav;
        if (target) onNavigate?.(target);
      });
    });

    const refreshDue = async () => {
      if (!dueEl) return;
      try {
        const count = await getDueReviewCount();
        dueEl.textContent = String(count);
        dueEl.setAttribute('aria-label', `Reviews due: ${count}`);
        dueEl.title = count === 1 ? '1 review waiting' : `${count} reviews waiting`;
        dueEl.hidden = count === 0;
      } catch {
        dueEl.hidden = true;
      }
    };

    refreshDue();

    return {
      refreshDue,
      destroy() {
        addModal?.close?.();
        addModal = null;
        unsubTheme();
      },
    };
  }

  return { html, bind };
}
