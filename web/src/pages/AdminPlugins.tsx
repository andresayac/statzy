import { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { admin, type PluginAdds, type PluginsAdmin } from '../api';
import { localized, t, type MessageKey } from '../i18n';
import { confirmAction, ErrorText, Icon, ListTable, Notice, SettingsSection, useAction, useLoad, WarnTag, LoadFailed, StaleNotice } from '../ui';

const ADDS: Record<PluginAdds, MessageKey> = {
  components: 'plugins.adds.components',
  themes: 'plugins.adds.themes',
  connectors: 'plugins.adds.connectors',
  formats: 'plugins.adds.formats',
};
const adds = (list: PluginAdds[]) => list.map((a) => t(ADDS[a])).join(', ');

/**
 * The installation's plugins, for its admins: those that come with the
 * platform, those installed from the gallery, and what the gallery offers. A
 * plugin installed or removed here loads (or goes) when the server starts
 * again; its server code runs only if SERVER_PLUGINS names it.
 */
export function PluginsSetting() {
  const { data, error, reload } = useLoad(() => admin.plugins(), []);
  const action = useAction();
  const [done, setDone] = useState<string | null>(null);

  if (!data) return error ? <LoadFailed error={error} retry={reload} /> : <div className="panel muted">{t('app.loading')}</div>;

  const restart = [
    ...data.pending.filter((p) => !p.skipped).map((p) => t('plugins.restart.installed', { name: p.name, version: p.version })),
    ...data.installed.filter((p) => p.removed).map((p) => t('plugins.restart.removed', { name: p.name })),
    ...data.installed.filter((p) => p.next_version && !p.removed).map((p) => t('plugins.restart.updated', { name: p.name, version: p.next_version! })),
  ];

  // There when the server started, and not loaded: starting again changes nothing until what is wrong is fixed.
  const skipped = data.pending.filter((p) => p.skipped);

  const install = async (p: NonNullable<PluginsAdmin['gallery']>['plugins'][number]) => {
    if (p.server && !(await confirmAction(t('plugins.confirmServer', { name: p.title }), { confirm: t(p.status === 'update' ? 'plugins.update' : 'plugins.install') }))) return;
    void action.run(async () => {
      const r = await admin.installPlugin(p.name, p.status === 'update');
      setDone(r.server && !r.server_runs ? t('plugins.installedServerOff', { name: p.title }) : t('plugins.installed', { name: p.title }));
      await reload();
    });
  };

  const remove = (p: PluginsAdmin['installed'][number]) => {
    void action.confirmRun(t('plugins.confirmRemove', { name: p.title }), { danger: true, confirm: t('plugins.remove') }, async () => {
      await admin.removePlugin(p.name);
      setDone(t('plugins.removed', { name: p.title }));
      await reload();
    });
  };

  const name = (p: { name: string; version: string; title: string; texts?: unknown }) => (
    <span className="lt-title">
      {localized(p as Parameters<typeof localized>[0], 'title')}
      <span className="muted small">
        {p.name} {p.version}
      </span>
    </span>
  );

  return (
    <>
      {error && <StaleNotice error={error} retry={reload} />}
      <SettingsSection wide title={t('plugins.title')} description={t('plugins.here')} info={t('plugins.intro')}>
        {(done || restart.length > 0 || skipped.length > 0 || action.error) && (
          <div className="set-row">
            {done && (
              <Notice tone="good">
                <p>{done}</p>
              </Notice>
            )}
            {restart.length > 0 && (
              <Notice tone="info">
                <p>{t('plugins.restart')}</p>
                <ul className="small">
                  {restart.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {skipped.length > 0 && (
              <Notice tone="warn">
                <p>{t('plugins.skipped')}</p>
                <ul className="small">
                  {skipped.map((p) => (
                    <li key={p.name}>
                      {p.name} {p.version}: {p.skipped}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            <ErrorText>{action.error}</ErrorText>
          </div>
        )}
        {data.installed.length > 0 && (
          <ListTable
            label={t('plugins.title')}
            rows={data.installed}
            rowKey={(p) => p.name}
            columns={[
              { key: 'plugin', kind: 'name', width: 'minmax(220px, 1.2fr)', title: t('plugins.col.plugin'), cell: (p) => name(p) },
              { key: 'adds', kind: 'text', width: 'minmax(0, 1.5fr)', title: t('plugins.col.adds'), cell: (p) => t('plugins.adds', { list: adds(p.adds) }) },
              {
                key: 'source',
                kind: 'text',
                width: 'minmax(min-content, 1fr)',
                title: t('plugins.col.source'),
                cell: (p) => (
                  <span className="lt-tags">
                    <span className="tag">{t(p.source === 'installed' ? 'plugins.fromGallery' : 'plugins.shipped')}</span>
                    {p.server && !p.server_runs && <WarnTag>{t('plugins.serverOff')}</WarnTag>}
                  </span>
                ),
              },
              {
                key: 'actions',
                kind: 'controls',
                width: 'max-content',
                title: t('common.actions'),
                quietTitle: true,
                cell: (p) =>
                  p.source === 'installed' && !p.removed ? (
                    <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} aria-label={t('plugins.removeNamed', { name: p.title })} onClick={() => void remove(p)}>
                      <Icon icon={Trash2} />
                    </button>
                  ) : null,
              },
            ]}
          />
        )}
      </SettingsSection>

      <SettingsSection wide title={t('plugins.gallery')} description={data.gallery ? t('plugins.galleryFrom', { url: data.gallery.url }) : t('plugins.noGallery')}>
        {data.gallery && (data.gallery.error || data.gallery.problems.length > 0 || data.gallery.plugins.length === 0) && (
          <div className="set-row">
            {data.gallery.error && <ErrorText>{data.gallery.error}</ErrorText>}
            {data.gallery.problems.length > 0 && <p className="muted small">{t('plugins.galleryProblems', { n: data.gallery.problems.length })}</p>}
            {!data.gallery.error && data.gallery.plugins.length === 0 && <p className="muted">{t('plugins.galleryEmpty')}</p>}
          </div>
        )}
        {data.gallery && data.gallery.plugins.length > 0 && (
          <ListTable
            label={t('plugins.gallery')}
            rows={data.gallery.plugins}
            rowKey={(p) => p.name}
            columns={[
              {
                key: 'plugin',
                kind: 'name',
                width: 'minmax(220px, 1.5fr)',
                title: t('plugins.col.plugin'),
                cell: (p) => (
                  <>
                    {name(p)}
                    {p.description && <span className="lt-sub">{p.description}</span>}
                  </>
                ),
              },
              {
                key: 'adds',
                kind: 'text',
                width: 'minmax(0, 1.2fr)',
                title: t('plugins.col.adds'),
                cell: (p) => (
                  <>
                    <span className="lt-line">
                      {t('plugins.adds', { list: adds(p.adds) })}
                      {p.author ? ` · ${p.author}` : ''}
                      {p.license ? ` · ${p.license}` : ''}
                    </span>
                    {p.server && <WarnTag>{t('plugins.hasServer')}</WarnTag>}
                  </>
                ),
              },
              {
                key: 'actions',
                kind: 'controls',
                width: 'max-content',
                title: t('common.actions'),
                quietTitle: true,
                cell: (p) =>
                  p.status === 'available' || p.status === 'update' ? (
                    <button type="button" className="btn btn-small" disabled={action.busy} onClick={() => void install(p)}>
                      <Icon icon={Download} />
                      {p.status === 'update' ? t('plugins.updateTo', { version: p.version }) : t('plugins.install')}
                    </button>
                  ) : (
                    <span className="tag">{t(p.status === 'shipped' ? 'plugins.shipped' : 'plugins.isInstalled')}</span>
                  ),
              },
            ]}
          />
        )}
      </SettingsSection>
    </>
  );
}
