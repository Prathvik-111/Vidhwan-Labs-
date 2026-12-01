import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { resetDb, setMockLatency, resetCookieJar } from "../mock-server/index.js";
import { clearApiState } from "../services/apiClient.js";

class IntersectionObserverMock {
  constructor(callback) { this.callback = callback; }
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.IntersectionObserver = IntersectionObserverMock;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
}
window.scrollTo = () => {};
HTMLCanvasElement.prototype.getContext = () => null;

beforeEach(() => {
  setMockLatency(0);
  resetCookieJar();
  resetDb({ persist: false });
  clearApiState();
});

afterEach(() => cleanup());
