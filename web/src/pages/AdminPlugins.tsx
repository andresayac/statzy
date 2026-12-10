import { useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { admin, type PluginAdds, type PluginsAdmin } from '../api';
import { localized, t, type MessageKey } from '../i18n';
import { confirmAction, ErrorText, Icon, Notice, SettingRow, SettingsSection, useAction, useLoad, WarnTag } from '../ui';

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

  if (error) return <ErrorText>{error}</ErrorText>;
  if (!data) return <div className="panel muted">{t('app.loading')}</div>;

  const restart = [
    ...data.pending.map((p) => t('plugins.restart.installed', { name: p.name, version: p.version })),
    ...data.installed.filter((p) => p.removed).map((p) => t('plugins.restart.removed', { name: p.name })),
    ...data.installed.filter((p) => p.next_version && !p.removed).map((p) => t('plugins.restart.updated', { name: p.name, version: p.next_version! })),
  ];

  const install = async (p: NonNullable<PluginsAdmin['gallery']>['plugins'][number]) => {
    if (p.server && !(await confirmAction(t('plugins.confirmServer', { name: p.title }), { confirm: t(p.status === 'update' ? 'plugins.update' : 'plugins.install') }))) return;
    void action.run(async () => {
      const r = await admin.installPlugin(p.name, p.status === 'update');
      setDone(r.server && !r.server_runs ? t('plugins.installedServerOff', { name: p.title }) : t('plugins.installed', { name: p.title }));
      await reload();
    });
  };

  const remove = async (p: PluginsAdmin['installed'][number]) => {
    if (!(await confirmAction(t('plugins.confirmRemove', { name: p.title }), { danger: true, confirm: t('plugins.remove') }))) return;
    void action.run(async () => {
      await admin.removePlugin(p.name);
      setDone(t('plugins.removed', { name: p.title }));
      await reload();
    });
  };

  const name = (p: { name: string; version: string; title: string; texts?: unknown }) => (
    <>
      {localized(p as Parameters<typeof localized>[0], 'title')}
      <span className="muted small">
        {p.name} {p.version}
      </span>
    </>
  );

  return (
    <>
      <SettingsSection title={t('plugins.title')} description={t('plugins.here')} info={t('plugins.intro')}>
        {(done || restart.length > 0 || action.error) && (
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
            <ErrorText>{action.error}</ErrorText>
          </div>
        )}
        {data.installed.map((p) => (
          <SettingRow
            key={p.name}
            id={`installed-${p.name}`}
            plain
            label={name(p)}
            description={t('plugins.adds', { list: adds(p.adds) })}
            control={
              <>
                <span className="tag">{t(p.source === 'installed' ? 'plugins.fromGallery' : 'plugins.shipped')}</span>
                {p.source === 'installed' && !p.removed && (
                  <button type="button" className="btn btn-small btn-ghost btn-danger-quiet" disabled={action.busy} aria-label={t('plugins.removeNamed', { name: p.title })} onClick={() => void remove(p)}>
                    <Icon icon={Trash2} />
                  </button>
                )}
              </>
            }
          >
            {p.server && !p.server_runs && <WarnTag>{t('plugins.serverOff')}</WarnTag>}
          </SettingRow>
        ))}
      </SettingsSection>

      <SettingsSection title={t('plugins.gallery')} description={data.gallery ? t('plugins.galleryFrom', { url: data.gallery.url }) : t('plugins.noGallery')}>
        {data.gallery && (data.gallery.error || data.gallery.problems.length > 0 || data.gallery.plugins.length === 0) && (
          <div className="set-row">
            {data.gallery.error && <ErrorText>{data.gallery.error}</ErrorText>}
            {data.gallery.problems.length > 0 && <p className="muted small">{t('plugins.galleryProblems', { n: data.gallery.problems.length })}</p>}
            {!data.gallery.error && data.gallery.plugins.length === 0 && <p className="muted">{t('plugins.galleryEmpty')}</p>}
          </div>
        )}
        {data.gallery?.plugins.map((p) => (
          <SettingRow
            key={p.name}
            id={`gallery-${p.name}`}
            plain
            label={name(p)}
            description={p.description}
            control={
              p.status === 'available' || p.status === 'update' ? (
                <button type="button" className="btn btn-small" disabled={action.busy} onClick={() => void install(p)}>
                  <Icon icon={Download} />
                  {p.status === 'update' ? t('plugins.updateTo', { version: p.version }) : t('plugins.install')}
                </button>
              ) : (
                <span className="tag">{t(p.status === 'shipped' ? 'plugins.shipped' : 'plugins.isInstalled')}</span>
              )
            }
          >
            <span className="muted small">
              {t('plugins.adds', { list: adds(p.adds) })}
              {p.author ? ` · ${p.author}` : ''}
              {p.license ? ` · ${p.license}` : ''}
            </span>
            {p.server && <WarnTag>{t('plugins.hasServer')}</WarnTag>}
          </SettingRow>
        ))}
      </SettingsSection>
    </>
  );
}
