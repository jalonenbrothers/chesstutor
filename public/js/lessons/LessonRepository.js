import { LessonValidator } from './LessonValidator.js';

/**
 * Loads reviewed, static lesson JSON and caches it. No DOM, no state mutation.
 * Lessons are only fetchable by catalog id — never by an arbitrary URL — and
 * everything fetched is validated before it escapes to the caller. A PHP
 * repository can replace this loader later without changing the runners.
 */
export class LessonRepository {
  constructor({ baseUrl = '/content/lessons/', fetchImpl, validator = new LessonValidator() } = {}) {
    this.baseUrl = baseUrl;
    // Bind at construction: a detached global fetch is illegal in browsers.
    this.fetchImpl = typeof fetchImpl === 'function'
      ? fetchImpl
      : typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
    this.validator = validator;
    this.#reset();
  }

  #reset() {
    this.catalogPromise = null;
    this.lessonPromises = new Map();
  }

  #requireFetch(context) {
    if (!this.fetchImpl) {
      throw new Error(`LessonRepository has no fetch implementation (${context}).`);
    }
  }

  async #fetchJson(url) {
    const response = await this.fetchImpl(url);
    if (!response.ok) throw new Error(`Content request failed: ${url}`);
    return response.json();
  }

  /** Validated catalog; cached after the first successful load. */
  loadCatalog() {
    if (!this.catalogPromise) {
      this.catalogPromise = (async () => {
        this.#requireFetch('loadCatalog');
        const catalog = await this.#fetchJson(this.baseUrl + 'catalog.json');
        const errors = this.validator.validateCatalog(catalog);
        if (errors.length) throw new Error(`Invalid lesson catalog: ${errors[0]}`);
        return catalog;
      })();
      this.catalogPromise.catch(() => { this.catalogPromise = null; });
    }
    return this.catalogPromise;
  }

  /**
   * Validated lesson by catalog id. Rejects ids that are not listed in the
   * catalog (so no external/arbitrary path can ever be fetched) and refuses
   * to surface malformed content.
   */
  async loadLesson(id) {
    if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id)) {
      throw new Error('Lesson id must be a catalog identifier.');
    }
    let entry = this.lessonPromises.get(id);
    if (!entry) {
      entry = (async () => {
        this.#requireFetch('loadLesson');
        const catalog = await this.loadCatalog();
        const listed = catalog.chapters.some(c => c.lessons.some(e => e.id === id));
        if (!listed) throw new Error(`Lesson "${id}" is not in the catalog.`);
        const lesson = await this.#fetchJson(this.baseUrl + id + '.json');
        // expectedId: the lesson file must claim the id that was requested.
        const errors = this.validator.validateLesson(lesson, catalog, { expectedId: id });
        if (errors.length) throw new Error(`Invalid lesson content "${id}": ${errors[0]}`);
        return lesson;
      })();
      this.lessonPromises.set(id, entry);
      entry.catch(() => { this.lessonPromises.delete(id); });
    }
    return entry;
  }

  /** Drop caches (used after content changes and in tests). */
  clearCache() {
    this.#reset();
  }
}
