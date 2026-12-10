/** What the frame gives the core plugin's script: the contract every component is written against. */
import type { ComponentImpl } from '../../src/shared/component-context';

declare global {
  interface Window {
    platform?: { version: number; defineComponent(tag: string, impl: ComponentImpl): void };
    echarts?: unknown;
  }
}
