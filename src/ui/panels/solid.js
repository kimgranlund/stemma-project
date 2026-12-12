// Solid for rail panels: one html template tag and a mount wrapper, so a panel
// is a component and its file still loads in Node tests. Solid's html module
// builds a template element as it loads, which needs `document`; it is loaded
// here only where there is one, so a test can import a panel for its pure
// model without a DOM (the template tag is never called there).

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, Switch, Match } from '../../vendor/solid/solid-js/solid.js';

const html = globalThis.document ? (await import('../../vendor/solid/html/html.js')).default : null;

/**
 * The html template tag, with For, Show, Switch and Match registered.
 * @type {(strings: TemplateStringsArray, ...values: any[]) => any}
 */
export const tpl = html ? html.define({ For, Show, Switch, Match }) : () => { throw new Error('tpl needs a DOM: mount panels in the page, and test their pure models in Node'); };

/**
 * A panel's mount from a component: renders Component(ctx) into the pane body and returns the disposer.
 * @param {(ctx: import('./index.js').PanelContext) => any} Component
 * @returns {(el: HTMLElement, ctx: import('./index.js').PanelContext) => () => void}
 */
export function solidPanel(Component) {
  return (el, ctx) => render(() => Component(ctx), el);
}
