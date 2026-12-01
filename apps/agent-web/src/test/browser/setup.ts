import { afterEach } from 'vitest';
import 'vitest-browser-react';
import '../../index.css';

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove('dark');
});
