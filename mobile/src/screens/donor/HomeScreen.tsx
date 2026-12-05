import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { useCallback, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { api, type Appeal, type DisasterAlert, type DonationListItem, type SuggestionsOut } from "../../api";
import { useAuth } from "../../auth";
import { Button, Card, ErrorBox, Screen } from "../../components/ui";
import { STATUS, shortDate } from "../../status";
import { colors } from "../../theme";

export default function HomeScreen() {
  const navigation = useNavigation<any>();
  const { user } = useAuth();
  const [active, setActive] = useState<DonationListItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [alert, setAlert] = useState<DisasterAlert | null>(null);
  const [appeal, setAppeal] = useState<Appeal | null>(null);
  const [needed, setNeeded] = useState<SuggestionsOut | null>(null);

  useFocusEffect(
    useCallback(() => {
      api<{ items: DonationListItem[] }>("/donations/mine?filter=active&limit=3")
        .then((d) => {
          setActive(d.items);
          setError(null);
        })
        .catch((e) => setError(e.message));
      // Phase 6: the most serious confirmed disaster, preferring the donor's own province
      api<DisasterAlert[]>("/alerts")
        .then((list) => {
          const serious = list.filter((a) => a.severity !== "watch");
          const home = user?.location_path[0];
          setAlert(serious.find((a) => a.severity === "severe" && a.places.some((p) => p.path[0] === home))
            ?? serious.find((a) => a.places.some((p) => p.path[0] === home))
            ?? serious.find((a) => a.severity === "severe") ?? null);
        })
        .catch(() => setAlert(null));
      // Phase 6B: the newest appeal for my province
      api<Appeal[]>("/appeals/active")
        .then((list) => setAppeal(list[0] ?? null))
        .catch(() => setAppeal(null));
      // Phase 7: most needed now in my province (season, Islamic events, need data)
      api<SuggestionsOut>("/suggestions")
        .then(setNeeded)
        .catch(() => setNeeded(null));
    }, [user]),
  );

  const firstName = user?.full_name.split(" ")[0] ?? "there";

  return (
    <Screen title={`Hi, ${firstName}`} sub={user?.location_path.slice(-2).join(", ") || undefined}>
      <View style={{ backgroundColor: colors.primary, borderRadius: 18, padding: 18, gap: 10 }}>
        <Text style={{ color: "#fff", fontSize: 18, fontWeight: "800" }}>Have something to give?</Text>
        <Text style={{ color: "#D5ECE5" }}>Take a photo, choose a pickup time, and our rider collects it.</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => navigation.navigate("Donate")}
          style={{ backgroundColor: "#fff", borderRadius: 12, height: 48, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ color: colors.primary, fontWeight: "800", fontSize: 16 }}>Donate now</Text>
        </Pressable>
      </View>

      {alert ? (
        <Pressable accessibilityRole="button" accessibilityHint="Opens disaster alerts" onPress={() => navigation.navigate("Alerts")}
          style={{ backgroundColor: alert.severity === "severe" ? colors.urgent : colors.warnSoft, borderRadius: 16, padding: 16, gap: 4 }}>
          <Text style={{ color: alert.severity === "severe" ? "#FFD9CC" : colors.warn, fontSize: 12, fontWeight: "800" }}>
            {alert.severity === "severe" ? "EMERGENCY" : "DISASTER ALERT"}
          </Text>
          <Text style={{ color: alert.severity === "severe" ? "#fff" : colors.ink, fontSize: 17, fontWeight: "800" }}>{alert.title}</Text>
          <Text style={{ color: alert.severity === "severe" ? "#FCE8E1" : colors.ink2 }}>
            {alert.needs.length ? `Needed: ${alert.needs.slice(0, 3).map((n) => n.name.toLowerCase()).join(", ")}. ` : ""}Tap to see how you can help ›
          </Text>
        </Pressable>
      ) : null}

      {appeal ? (
        <Pressable accessibilityRole="button" accessibilityHint="Opens appeals" onPress={() => navigation.navigate("Alerts")}
          style={{ backgroundColor: colors.primarySoft, borderRadius: 16, padding: 16, gap: 4, borderWidth: 1.5, borderColor: colors.primary }}>
          <Text style={{ color: colors.primaryDark, fontSize: 12, fontWeight: "800" }}>APPEAL · {appeal.place.slice(-1)[0]?.toUpperCase()}</Text>
          <Text style={{ color: colors.ink, fontSize: 17, fontWeight: "800" }}>{appeal.title}</Text>
          <Text style={{ color: colors.ink2 }} numberOfLines={2}>{appeal.message}</Text>
          <Text style={{ color: colors.primary, fontWeight: "800" }}>See what to give ›</Text>
        </Pressable>
      ) : null}

      <ErrorBox message={error} />

      {active.length ? (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 16, fontWeight: "800", color: colors.ink }}>Your active donations</Text>
          {active.map((d) => {
            const s = STATUS[d.status];
            return (
              <Pressable key={d.id} accessibilityRole="button" onPress={() => navigation.navigate("DonationDetail", { id: d.id })}>
                <Card>
                  <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
                    {d.photo_url ? <Image source={{ uri: d.photo_url }} style={{ width: 48, height: 48, borderRadius: 10 }} /> : null}
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: "700", color: colors.ink }} numberOfLines={1}>{d.title}</Text>
                      <Text style={{ fontSize: 12, color: colors.muted }}>{d.category.name} · {shortDate(d.created_at)}</Text>
                    </View>
                    <Text style={{ fontSize: 11, fontWeight: "800", color: s.fg, backgroundColor: s.bg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: "hidden" }}>
                      {s.label}
                    </Text>
                  </View>
                </Card>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {needed && needed.items.length ? (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 16, fontWeight: "800", color: colors.ink }}>
            Most needed now{needed.province ? ` in ${needed.province.name}` : ""}
          </Text>
          <Card>
            <View style={{ gap: 14 }}>
              {needed.items.slice(0, 4).map((s, i) => (
                <Pressable key={s.category_id} accessibilityRole="button" accessibilityHint={`Donate ${s.name.toLowerCase()}`}
                  onPress={() => navigation.navigate("Donate", { categoryId: s.category_id, forText: `${s.name} (${s.reasons[0]?.why ?? "most needed now"})` })}
                  style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
                  <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: colors.primarySoft, alignItems: "center", justifyContent: "center" }}>
                    <Text style={{ color: colors.primaryDark, fontWeight: "800" }}>{i + 1}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: "800", color: colors.ink }}>{s.name}</Text>
                    <Text style={{ fontSize: 12, color: colors.muted }} numberOfLines={2}>{s.reasons[0]?.why}</Text>
                  </View>
                  <Text style={{ color: colors.primary, fontWeight: "800" }}>Give ›</Text>
                </Pressable>
              ))}
            </View>
          </Card>
        </View>
      ) : null}

      <Button label="What is needed where" variant="outline" onPress={() => navigation.navigate("Needs")} />
    </Screen>
  );
}
