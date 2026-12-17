import { createRoot } from 'react-dom/client';
import { RootRouter } from './WebsiteRouter.tsx';
import '../src/index.css';

createRoot(document.getElementById('root')!).render(<RootRouter />);
