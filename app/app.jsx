import { Home } from './home.jsx';
import { Account } from './account.jsx';
import { Workspaces } from './workspaces.jsx';
import { Device } from './device.jsx';
import { Viewer } from './viewer.jsx';

const PAGES = { home: Home, account: Account, workspaces: Workspaces, device: Device, viewer: Viewer };
export const App = ({ page, ...props }) => { const Page = PAGES[page]; return <Page {...props} />; };
