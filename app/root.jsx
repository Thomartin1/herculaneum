// What wraps every page, on the server and in the browser: Motion's one transition, the features it needs, and the in-page dialogs.
import { LazyMotion, MotionConfig, domMax, useReducedMotion } from 'motion/react';
import { SPRING, CUT } from './motion.js';
import { Overlays } from './overlay.jsx';
import { Palette } from './palette.jsx';
import { FocusRing } from './ring.jsx';

export function Root({ children }) {
  const calm = useReducedMotion();
  return (
    <MotionConfig reducedMotion="user" transition={calm ? CUT : SPRING}>
      <LazyMotion features={domMax} strict={false}><Overlays><Palette>{children}</Palette><FocusRing /></Overlays></LazyMotion>
    </MotionConfig>
  );
}
