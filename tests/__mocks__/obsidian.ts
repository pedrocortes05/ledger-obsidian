/* Minimal stand-in for the obsidian module in unit tests. */
/* eslint-disable @typescript-eslint/no-extraneous-class, @typescript-eslint/explicit-function-return-type */
export const Platform = { isMobile: false };

export class Notice {
  public static messages: string[] = [];
  constructor(message: string) {
    Notice.messages.push(message);
  }
}

export const debounce = <T extends unknown[]>(fn: (...args: T) => unknown) => {
  const wrapped = (...args: T): void => {
    fn(...args);
  };
  wrapped.cancel = () => wrapped;
  wrapped.run = () => undefined;
  return wrapped;
};

export class Modal {
  public contentEl = Object.assign(document.createElement('div'), {
    empty(this: HTMLElement): void {
      this.replaceChildren();
    },
  });
  public titleEl = document.createElement('div');
  public containerEl = Object.assign(document.createElement('div'), {
    addClass(this: HTMLElement, cls: string): void {
      this.classList.add(cls);
    },
  });
  public modalEl = Object.assign(document.createElement('div'), {
    addClass: (): void => undefined,
  });
  constructor(public app: unknown) {}
  public open(): void {
    (this as unknown as { onOpen: () => void }).onOpen();
  }
  public close(): void {
    (this as unknown as { onClose: () => void }).onClose();
  }
}

export class Setting {
  constructor(public containerEl: HTMLElement) {}
  public addButton(): this {
    return this;
  }
}

export class TFile {}
export class FileView {}
export class Plugin {}
export class PluginSettingTab {}
export class MarkdownView {}
export class MarkdownRenderChild {}
export class FileSystemAdapter {}
export const parseYaml = (s: string): unknown => JSON.parse(s);
export const normalizePath = (path: string): string => path;
export const addIcon = (): void => undefined;
