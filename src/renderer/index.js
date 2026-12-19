import NoteWorkbench from './components/NoteWorkbench.vue';
import { setPluginContext } from './api';
import './styles.css';

export function activate(ctx) {
  setPluginContext(ctx);

  ctx.panels.registerGlobal({
    id: 'mir-note',
    label: '备忘',
    subtitle: 'Notes',
    icon: '📝',
    order: 46,
    component: NoteWorkbench
  });

  if (ctx.commands?.register) {
    ctx.commands.register({
      id: 'mir-note:open',
      label: '备忘: 打开备忘面板',
      run: () => {
        ctx.panels.activateGlobal('mir-note');
      }
    });

    ctx.commands.register({
      id: 'mir-note:quick-capture',
      label: '备忘: 记一笔',
      run: () => {
        ctx.panels.activateGlobal('mir-note');
        window.dispatchEvent(new CustomEvent('mir-note:quick-capture'));
      }
    });
  }

  ctx.logger?.info?.('mir-note renderer plugin activated');
}

export function deactivate() {
  setPluginContext(null);
}
