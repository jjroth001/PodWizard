import Constants from 'expo-constants';
import { Linking } from 'react-native';

import { RowDivider } from '@/components/picker-row';
import { LinkRow, Row, Section, SettingsPage } from '@/components/settings-ui';

export default function AboutSettings() {
  return (
    <SettingsPage title="About Pod Wizard">
      <Section>
        <Row
          label={`Pod Wizard ${Constants.expoConfig?.version ?? ''}`}
          hint="Free and open source (GPL-3.0). No account, no ads, no tracking: your podcasts and listening history stay on this phone. Pod Wizard talks only to the podcast hosts you follow, Apple’s public directory for search and charts, Podcast Index if you add a key, and Hugging Face once if you download a speech model."
        />
        <RowDivider />
        <LinkRow
          icon="info"
          label="Source code"
          hint="github.com/jjroth001/PodWizard"
          onPress={() => void Linking.openURL('https://github.com/jjroth001/PodWizard')}
        />
      </Section>
    </SettingsPage>
  );
}
