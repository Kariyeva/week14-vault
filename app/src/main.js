import { Buffer } from 'buffer';
import './styles.css';
globalThis.Buffer ??= Buffer;
void import('./ui.js');
