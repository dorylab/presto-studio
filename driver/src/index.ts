import { defineDriver } from '@getdory/app-protocol/driver';
import type { RemoteConfig } from '@getdory/app-protocol';
import manifest from '../../dory.manifest.json' with { type: 'json' };
import { connect } from './distributed.ts';

export const { hello, test, open } = defineDriver<RemoteConfig>({ features: manifest.driver, open: connect });
