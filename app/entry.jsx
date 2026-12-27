import { hydrateRoot } from 'react-dom/client';
import { LazyMotion, domAnimation, MotionConfig } from 'motion/react';
import { App } from './app.jsx';

const props = JSON.parse(document.getElementById('herc-props').textContent);
hydrateRoot(document.getElementById('root'), <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation}><App {...props} /></LazyMotion></MotionConfig>);
