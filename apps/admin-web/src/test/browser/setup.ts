import { afterEach } from 'vitest';
import 'vitest-browser-react';
import '../../index.css';

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove('dark');
  document.documentElement.classList.remove('app-shell-scroll-locked');
  document.documentElement.style.removeProperty('--app-viewport-height');
  document.documentElement.style.removeProperty('--app-viewport-offset-top');
});
