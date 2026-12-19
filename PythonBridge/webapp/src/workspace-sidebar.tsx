import {useEffect, useRef, useState} from 'react';
import {pageAccess} from './workspace-access';
import {Icon, type IconName} from './icons';
import {AppearanceControls, useProfile} from './profile';
import {CommandPalette, rememberPage, type PaletteItem} from './command-palette';
import type {Session} from './api';
import ofiLogo from './assets/ofi-logo.png';

type NavItem = {key: string; label: string; icon: IconName; allowed: boolean};
/** The navigation this user sees: groups of pages allowed by scope and page permission. The address bar
 * accepts exactly these pages (see navigablePage). */
export function navigationGroups(session: Session) {
  const has = (...scopes: string[]) => session.is_admin || scopes.some(scope => session.scopes.includes(scope));
  const groups: {label: string; items: NavItem[]}[] = [
    {
      label: 'Reports',
      items: [{key: 'overview', label: 'Overview', icon: 'analysis', allowed: has('Opportunity')}]
    },
    {
      label: 'Sales workspace',
      items: [
        {key: 'opportunities', label: 'Opportunities', icon: 'opportunity', allowed: has('Opportunity')},
        {key: 'customers', label: 'Customers', icon: 'customer', allowed: has('Customer')},
        {key: 'products', label: 'Products', icon: 'package', allowed: has('Product')}
      ]
    },
    {
      label: 'Packaging',
      items: [
        {
          key: 'requests',
          label: 'Packaging Requests',
          icon: 'package',
          allowed: has('Opportunity', 'Packaging', 'PackagingManager')
        },
        {
          key: 'packaging-configs',
          label: 'Packaging Configs',
          icon: 'layout',
          allowed: has('Opportunity', 'Packaging', 'PackagingManager')
        },
        {key: 'materials', label: 'Packaging Material', icon: 'package', allowed: has('Packaging', 'PackagingManager')},
        {key: 'prices', label: 'Packaging Pricing', icon: 'price', allowed: has('Packaging', 'PackagingManager')},
        {
          key: 'packaging-types',
          label: 'Packaging Type Master',
          icon: 'grade',
          allowed: has('Packaging', 'PackagingManager')
        },
        {
          key: 'grade-densities',
          label: 'Grade Density Master',
          icon: 'grade',
          allowed: has('Packaging', 'PackagingManager')
        },
        {
          key: 'packaging-dimensions',
          label: 'Packaging Dimension Master',
          icon: 'layout',
          allowed: has('Packaging', 'PackagingManager')
        },
        {key: 'containers', label: 'Container Type Master', icon: 'package', allowed: session.is_admin}
      ]
    },
    {
      label: 'NPD / R&D',
      items: [
        {key: 'ingredients', label: 'Ingredients Master', icon: 'package', allowed: has('NPD', 'NPDManager')},
        {key: 'ingredient-prices', label: 'Ingredient Pricing', icon: 'price', allowed: has('NPD', 'NPDManager')},
        {
          key: 'recipe-requests',
          label: 'Recipe Requests',
          icon: 'list',
          allowed: has('NPD', 'NPDManager', 'Opportunity')
        },
        {
          key: 'recipe-sheets',
          label: 'Recipe Sheets',
          icon: 'calculator',
          allowed: has('NPD', 'NPDManager', 'Opportunity')
        },
        {
          key: 'recipe-codes',
          label: 'Recipe Code',
          icon: 'notes',
          allowed: has('NPD', 'NPDManager', 'Opportunity')
        },
        {
          key: 'sample-tracking',
          label: 'Sample Tracking',
          icon: 'package',
          allowed: has('NPD', 'NPDManager', 'Opportunity', 'Packaging', 'PackagingManager')
        },
        {key: 'npd-categories', label: 'NPD Category', icon: 'grade', allowed: has('NPD', 'NPDManager')},
        {key: 'ingredient-groups', label: 'Ingredient Group', icon: 'grade', allowed: has('NPD', 'NPDManager')}
      ]
    },
    {
      label: 'Raw materials',
      items: [
        {key: 'raw-materials', label: 'Raw Material', icon: 'package', allowed: has('RawMaterial')},
        {key: 'raw-prices', label: 'Raw Pricing', icon: 'price', allowed: has('RawMaterial')},
        {key: 'raw-grades', label: 'Raw Grade Master', icon: 'grade', allowed: has('RawMaterial')}
      ]
    },
    {
      label: 'Shared masters',
      items: [
        {key: 'categories', label: 'Category Master', icon: 'grade', allowed: has('Product')},
        {
          key: 'loss-defaults',
          label: 'Loss Process Master',
          icon: 'calculator',
          allowed: has('Opportunity', 'Product')
        },
        {key: 'loss-processes', label: 'Process Types', icon: 'calculator', allowed: has('Opportunity', 'Product')},
        {key: 'ports', label: 'Ports of Entry', icon: 'customer', allowed: has('Opportunity', 'Customer')},
        {
          key: 'vendors',
          label: 'Vendors',
          icon: 'customer',
          allowed: has('Packaging', 'PackagingManager', 'NPD', 'NPDManager')
        },
        {
          key: 'conversions',
          label: 'Unit Conversions',
          icon: 'price',
          allowed: has('Packaging', 'PackagingManager', 'RawMaterial')
        },
        {
          key: 'uoms',
          label: 'Units of Measure',
          icon: 'package',
          allowed: session.is_admin || (!!session.permissions && pageAccess(session, 'uoms'))
        }
      ]
    },
    ...(session.is_admin
      ? [
          {
            label: 'Administrator',
            items: [
              {key: 'admin-roles', label: 'User role', icon: 'grade' as IconName, allowed: true},
              {key: 'admin-users', label: 'User master', icon: 'customer' as IconName, allowed: true},
              {key: 'admin-markets', label: 'Market Master', icon: 'package' as IconName, allowed: true},
              {key: 'admin-currencies', label: 'Currency Master', icon: 'price' as IconName, allowed: true},
              {key: 'admin-webhooks', label: 'Power Automate', icon: 'settings' as IconName, allowed: true}
            ]
          }
        ]
      : [])
  ];
  return groups
    .map(group => ({
      ...group,
      items: group.items.filter(
        item => item.allowed && (item.key.startsWith('admin-') || pageAccess(session, item.key))
      )
    }))
    .filter(group => group.items.length > 0);
}

export function navigablePage(session: Session, page: string) {
  return navigationGroups(session).some(group => group.items.some(item => item.key === page));
}

const COLLAPSED = 'bridge:nav-collapsed';
function readCollapsed(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(COLLAPSED) || '[]');
    return Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function WorkspaceSidebar({
  session,
  tab,
  onNavigate
}: {
  session: Session;
  tab: string;
  onNavigate: (tab: string) => void;
}) {
  const visibleGroups = navigationGroups(session);
  const {profile, ready, saving, save, setAppearance} = useProfile();
  const favourites = (profile.settings.favourites ?? []).filter(key =>
    visibleGroups.some(group => group.items.some(item => item.key === key))
  );
  const [collapsed, setCollapsed] = useState(readCollapsed),
    [palette, setPalette] = useState(false);
  const saving$ = useRef(false);
  useEffect(() => rememberPage(tab), [tab]);
  // Ctrl K / ⌘K opens the page and record search from anywhere.
  useEffect(() => {
    const open = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', open);
    return () => window.removeEventListener('keydown', open);
  }, []);
  const toggleGroup = (label: string) =>
    setCollapsed(list => {
      const next = list.includes(label) ? list.filter(x => x !== label) : [...list, label];
      try {
        localStorage.setItem(COLLAPSED, JSON.stringify(next));
      } catch {
        /* collapsed groups are a convenience; they reset when storage is unavailable */
      }
      return next;
    });
  async function toggleFavourite(key: string) {
    if (saving$.current || !ready || saving) return;
    saving$.current = true;
    const previous = profile.settings,
      next = favourites.includes(key) ? favourites.filter(k => k !== key) : [...favourites, key].slice(0, 20);
    setAppearance({favourites: next});
    try {
      await save({...previous, favourites: next});
    } catch {
      setAppearance({favourites: previous.favourites ?? []});
    } finally {
      saving$.current = false;
    }
  }
  const items = visibleGroups.flatMap(group => group.items.map(item => ({...item, group: group.label})));
  const label = (item: NavItem) =>
    item.key === 'packaging-types'
      ? 'Packaging Types'
      : item.key === 'packaging-dimensions'
        ? 'Packaging Dimensions'
        : item.label;
  const navButton = (item: NavItem, favourite: boolean) => (
    <div className={'nav-item' + (favourites.includes(item.key) ? ' is-favourite' : '')} key={item.key}>
      <button
        title={item.label}
        aria-label={item.label}
        aria-current={tab === item.key && !favourite ? 'page' : undefined}
        className={tab === item.key ? 'active' : ''}
        onClick={() => onNavigate(item.key)}
      >
        <Icon name={item.icon} />
        <span className="nav-text">{label(item)}</span>
      </button>
      {!favourite && (
        <button
          className="nav-favourite"
          aria-label={
            favourites.includes(item.key)
              ? 'Remove ' + label(item) + ' from favourites'
              : 'Add ' + label(item) + ' to favourites'
          }
          aria-pressed={favourites.includes(item.key)}
          title={favourites.includes(item.key) ? 'Remove from favourites' : 'Add to favourites'}
          disabled={!ready || saving}
          onClick={() => void toggleFavourite(item.key)}
        >
          <Icon name="star" />
        </button>
      )}
    </div>
  );
  return (
    <aside className="sidebar">
      <div className="brand">
        <img className="logo" src={ofiLogo} alt="ofi" width={73} height={48} />
        <div>
          Presales PL3.0<small>Commercial workspace</small>
        </div>
      </div>
      <button
        className="nav-search"
        aria-label="Go to page or record"
        aria-keyshortcuts="Control+K"
        title="Go to page or record (Ctrl K)"
        onClick={() => setPalette(true)}
      >
        <Icon name="search" />
        <span className="nav-text">Search…</span>
        <kbd>Ctrl K</kbd>
      </button>
      <nav aria-label="Workspace navigation">
        {favourites.length > 0 && (
          <section className="nav-group nav-favourites" aria-label="Favourites">
            <h2 className="nav-group-title">Favourites</h2>
            {favourites.map(key => {
              const item = items.find(x => x.key === key)!;
              return navButton(item, true);
            })}
          </section>
        )}
        {visibleGroups.map(group => {
          // The group holding the current page always stays open.
          const closed = collapsed.includes(group.label) && !group.items.some(item => item.key === tab);
          return (
            <section className={'nav-group' + (closed ? ' collapsed' : '')} aria-label={group.label} key={group.label}>
              <h2 className="nav-group-title">
                <button
                  className="nav-group-toggle"
                  aria-expanded={!closed}
                  aria-label={group.label + ' pages'}
                  onClick={() => toggleGroup(group.label)}
                >
                  <span>{group.label}</span>
                  {closed && <small>{group.items.length}</small>}
                  <Icon name={closed ? 'right' : 'down'} />
                </button>
              </h2>
              {group.items.map(item => navButton(item, false))}
            </section>
          );
        })}
      </nav>
      <div className="sidebar-account">
        <AppearanceControls />
        <div className="identity">
          <span className="avatar">{session.username.slice(0, 1).toUpperCase()}</span>
          <div>
            {session.username}
            <small>{session.scopes.join(' · ')}</small>
          </div>
        </div>
      </div>
      {palette && (
        <CommandPalette
          items={items.map(
            item => ({key: item.key, label: label(item), icon: item.icon, group: item.group}) as PaletteItem
          )}
          favourites={favourites}
          canOpen={page => items.some(item => item.key === page)}
          onNavigate={onNavigate}
          onClose={() => setPalette(false)}
        />
      )}
    </aside>
  );
}
