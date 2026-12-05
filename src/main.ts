import './styles.css';
import { CatchmentShiftApp } from './ui/app';

const root = document.querySelector<HTMLElement>('#app');
if (!root) {
  throw new Error('Root #app element not found');
}

new CatchmentShiftApp(root);
