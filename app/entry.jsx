import { hydrateRoot } from 'react-dom/client';
import { App } from './app.jsx';
import { Root } from './root.jsx';

const props = JSON.parse(document.getElementById('herc-props').textContent);
hydrateRoot(document.getElementById('root'), <Root><App {...props} /></Root>);
