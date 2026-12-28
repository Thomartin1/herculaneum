import { createContext, useContext } from 'react';
/** openDoc is set only where a document can open in place (Home). */
export const Nav = createContext({ openDoc: null });
export const useNav = () => useContext(Nav);
