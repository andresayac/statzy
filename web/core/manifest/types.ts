import type { AttributeSyntax } from '../../../src/shared/attribute-syntax.js';

/** The shape of the core plugin's manifest (plugin.json): what the platform reads of a plugin's components. */

export interface AttributeManifest {
  type: 'string' | 'number' | 'boolean' | 'enum' | 'data' | 'column' | 'columns' | 'format' | 'condition' | 'drill' | 'edit' | 'filters' | 'tab' | 'asset';
  description: string;
  required?: boolean;
  /** The attribute naming the data source its columns are of (data, unless said). */
  of?: string;
  values?: string[];
  default?: string | number | boolean;
  min?: number;
  max?: number;
  /** For a string attribute: the small language it is written in, checked when the page is saved. */
  syntax?: AttributeSyntax;
}

export interface ComponentManifest {
  tag: string;
  title: string;
  description: string;
  attributes: Record<string, AttributeManifest>;
  example: string;
}

export interface PluginManifest {
  name: string;
  version: string;
  title: string;
  description: string;
  entry: string;
  components: ComponentManifest[];
  translations: Record<string, { title: string; description: string }>;
}
