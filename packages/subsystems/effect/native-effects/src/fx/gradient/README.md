# Gradient

`Start Position` と `End Position` で位置を補間の進行率に変換し、`Frequency`・`Phase`・`Skew`・`Mirror Repeat` を適用します。`Interpolation` の Function Curve はこの進行率をXとし、Yが0で `Value A`、1で `Value B` になるように `scalar` を出力します。既定値は Linear です。Smooth Pulseを選ぶと1区間で A → B → A と変化します。Yが0〜1を越えると、A・Bの外側の値も出力します。

`vector` は `scalar` の空間勾配です。カーブの傾きと、進行率・`Value A`・`Value B` の空間変化を反映します。ミラー反復ではカーブを逆向きに辿る側の進行率の勾配が反転します。曲線の段差や周期の継ぎ目では、不連続な変化から生じる勾配を0とします。

## Conic

`Type` を Conic にすると、`Center` から見た角度が補間位置になります。`Center` は共通座標で指定します。`Angle` は補間位置 `0` の向きで、`0` は上、`0.25` は右、`1` は一周を表します。等方座標で角度を求めるため、縦横比にかかわらず向きが一致します。`Size Reference` は Linear と Radial の距離の換算に使います。

`Start Position` と `End Position` は `Angle` から時計回りに測った角度を turn で指定します。`0` から `1` で一周、`0` から `0.25` で最初の90°が補間区間になります。`Clamp to Edge` がオンなら区間の外側は端の補間位置に固定され、オフなら区間外にも周期を繰り返します。逆順なら補間が逆向きになり、同値ならその角度に段差を置きます。

既定では一周で `Value A` から `Value B` に進み、基準線で `Value A` に戻ります。区間・`Frequency`・`Phase`・`Skew` が既定値なら、`Mirror Repeat` をオンにすると半周ずつ往復します。同じ条件で `Interpolation` を Smooth Pulse にすると、基準線の両側の値と傾きがつながります。

中心点は角度座標 `0` としてカーブを評価します。角度による勾配は円の接線方向で、中心へ近づくほど大きくなります。中心点と折り返し線では角度による勾配を0とし、`Value A`・`Value B` などの入力による空間変化は勾配に反映します。
