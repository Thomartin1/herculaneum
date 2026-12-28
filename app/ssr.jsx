// Built for the server (dist/ssr.mjs): the same components the browser hydrates, rendered to a string.
import { renderToString } from 'react-dom/server';
import { App } from './app.jsx';
import { Root } from './root.jsx';
export { surroundRule, surround, contrast, parseRgb, acceptBackground, tileRules } from './colour.js';
export { tagged } from './comments.js';

export const renderApp = (props) => renderToString(<Root><App {...props} /></Root>);
