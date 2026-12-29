import { useEffect, useRef, useState } from 'react';
import NumberFlow from '@number-flow/react';
import { AnimatePresence, m } from 'motion/react';

/** Shimmering stand-ins for the side panel while it loads. They are in the first paint, so they cost no move; only the switch to content animates. */
export const Skeleton = () => (
  <div className="skel" aria-busy="true" aria-label="Loading">
    <div className="skel-tabs"><i /><i /><i /><i /></div>
    {[0, 1, 2].map((i) => <div className="card" key={i}><i className="w60" /><i className="w90" /><i className="w40" /></div>)}
  </div>
);
const ROLL = { duration: 260, easing: 'cubic-bezier(.3,1.3,.5,1)' };
/** A number that rolls digit by digit (NumberFlow). It follows the system's reduced-motion setting itself and gives a screen reader the whole number. */
export const Roll = ({ value, id }) => <NumberFlow id={id} className="roll" value={value} format={{ useGrouping: false }} transformTiming={ROLL} spinTiming={ROLL} opacityTiming={{ duration: 160, easing: 'ease-out' }} />;

const Check = () => (
  <m.svg className="check" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <m.path d="M3 8.5l3.2 3.2L13 4.8" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} /></m.svg>
);
/** A button that answers in its own label: pressed, it says `answer` with a drawn check for a moment and then goes back. `onPress` returns false when nothing happened, which gets no answer. */
export function Answer({ children, answer, onPress, ...rest }) {
  // Until the page has hydrated the label is plain: server markup carries no style attribute, and a Motion element writes one.
  const [done, setDone] = useState(false), [ready, setReady] = useState(false), timer = useRef(0);
  useEffect(() => setReady(true), []);
  const press = async (ev) => {
    if ((await onPress(ev)) === false) return;
    setDone(true); clearTimeout(timer.current); timer.current = setTimeout(() => setDone(false), 1600);
  };
  return (
    <button {...rest} onClick={press}>
      {!ready ? <span className="ans" aria-live="polite">{children}</span> : <span className="ans" aria-live="polite">
        <AnimatePresence initial={false}>
          <m.span key={done ? 'a' : 'q'} initial={{ opacity: 0, y: 8, filter: 'blur(2px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} exit={{ opacity: 0, y: -3, filter: 'blur(2px)' }}>{done ? <><Check />{' '}{answer}</> : children}</m.span>
        </AnimatePresence>
      </span>}
    </button>
  );
}
