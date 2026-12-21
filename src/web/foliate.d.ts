/** The parts of foliate-js this app uses; it comes without types. */
declare module "foliate-js/view.js" {
  export class View extends HTMLElement {
    renderer: HTMLElement & { setStyles?(css: string): void };
    open(book: KindleBook): Promise<void>;
    init(options: { lastLocation?: string }): Promise<void>;
    close(): void;
    next(): Promise<void>;
    prev(): Promise<void>;
    goToFraction(fraction: number): Promise<void>;
  }
  type KindleBook = import("foliate-js/mobi.js").KindleBook;
}

declare module "foliate-js/mobi.js" {
  export interface KindleBook {
    dir?: "ltr" | "rtl";
  }
  export class MOBI {
    constructor(options: { unzlib: (data: Uint8Array) => Uint8Array });
    open(file: Blob): Promise<KindleBook>;
  }
}
