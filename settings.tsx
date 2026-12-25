import {
	ErrorLine,
	RowList,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { SettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["settings"] as const;

export function SettingsPart({ held, readOnly }: ThingSettingsProps<typeof SettingsKind, typeof SETTINGS_READ>) {
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const { t } = useMessages(messages);
	return (
		<>
			<RowList>
				<SwitchRow
					checked={held.data.settings.auto}
					description={t("autoLine")}
					label={t("auto")}
					{...(edit && { onChange: (auto: boolean) => void action.overlap((ctx) => edit.set({ auto }, ctx)) })}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</>
	);
}
