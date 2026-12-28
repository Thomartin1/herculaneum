import { AnimatePresence, m, useIsPresent } from 'motion/react';
import { IN } from './motion.js';

/** Shimmering stand-ins for the side panel while it loads. They are in the first paint, so they cost no move; only the switch to content animates. */
export const Skeleton = () => (
  <div className="skel" aria-busy="true" aria-label="Loading">
    <div className="skel-tabs"><i /><i /><i /><i /></div>
    {[0, 1, 2].map((i) => <div className="card" key={i}><i className="w60" /><i className="w90" /><i className="w40" /></div>)}
  </div>
);
const Digit = ({ value }) => {
  const here = useIsPresent();
  return <m.span aria-hidden={here ? undefined : true} initial={{ y: IN * 0.6, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -IN * 0.2, opacity: 0, filter: 'blur(2px)' }}>{value}</m.span>;
};
/** A number that rolls: the old one leaves upward and the new one comes from below. A change of number is the only thing that moves. */
export function Roll({ value, id }) {
  return (
    <span className="roll" id={id} aria-live="polite">
      <AnimatePresence mode="popLayout" initial={false}>
        <Digit key={value} value={value} />
      </AnimatePresence>
    </span>
  );
}
