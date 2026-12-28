// Built for the server (dist/ssr.mjs): the same components the browser hydrates, rendered to a string.
import { renderToString } from 'react-dom/server';
import { MotionConfig, LazyMotion, domAnimation } from 'motion/react';
import { App } from './app.jsx';
export { surroundRule, surround, contrast, parseRgb, acceptBackground } from './colour.js';
export { tagged } from './comments.js';

export const renderApp = (props) => renderToString(<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation}><App {...props} /></LazyMotion></MotionConfig>);
