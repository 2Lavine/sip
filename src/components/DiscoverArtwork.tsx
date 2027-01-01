/**
 * [INPUT]: 静态引入 assets/discover/ 下 11 张编辑插画（主视觉横幅、TED 黑猫右卡、专题卡头图与乔木推荐分类方标）。
 * [OUTPUT]: 导出 DISCOVER_HERO_IMAGES、DISCOVER_TOPIC_IMAGES 以及 DiscoverQiaomuBadge 连续圆角分类徽标组件。
 * [POS]: 探索发现页视觉资源统一入口，供 DiscoverEditorialHero、DiscoverTopicGallery 与乔木推荐分区共用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, View } from "nsh";
import heroBooks from "../../assets/discover/hero-books.jpg";
import heroLuminaries from "../../assets/discover/hero-luminaries.jpg";
import heroPodcasts from "../../assets/discover/hero-podcasts.jpg";
import heroTedCat from "../../assets/discover/hero-ted-cat.jpg";
import qiaomuBlog from "../../assets/discover/qiaomu-blog.jpg";
import qiaomuNewsletter from "../../assets/discover/qiaomu-newsletter.jpg";
import qiaomuPodcast from "../../assets/discover/qiaomu-podcast.jpg";
import qiaomuWechat from "../../assets/discover/qiaomu-wechat.jpg";
import packAiFrontier from "../../assets/discover/pack-ai-frontier.jpg";
import packCnReading from "../../assets/discover/pack-cn-reading.jpg";
import packCnSocial from "../../assets/discover/pack-cn-social.jpg";
import packHardcoreVideo from "../../assets/discover/pack-hardcore-video.jpg";
import packOpenSource from "../../assets/discover/pack-open-source.jpg";
import packXBuilders from "../../assets/discover/pack-x-builders.jpg";
import topicPinterest from "../../assets/discover/topic-pinterest.jpg";
import topicTed from "../../assets/discover/topic-ted.jpg";
import topicX from "../../assets/discover/topic-x.jpg";

export const DISCOVER_HERO_IMAGES = {
  luminaries: heroLuminaries,
  books: heroBooks,
  podcasts: heroPodcasts,
  tedCat: heroTedCat,
} as const;

export const DISCOVER_TOPIC_IMAGES = {
  ted: topicTed,
  x: topicX,
  pinterest: topicPinterest,
} as const;

const QIAOMU_BADGE_MAP: Record<string, typeof qiaomuBlog> = {
  微信公众号: qiaomuWechat,
  播客: qiaomuPodcast,
  Newsletter: qiaomuNewsletter,
  博客与资讯: qiaomuBlog,
};

export function DiscoverQiaomuBadge(props: { divider: string; size?: number }) {
  const size = props.size ?? 48;
  const radius = Math.round(size * 0.25);
  const src = () => QIAOMU_BADGE_MAP[props.divider] ?? qiaomuBlog;

  return (
    <View
      class="shrink-0 overflow-hidden bg-muted border border-black/5 dark:border-white/10"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        borderCurve: "continuous",
      }}
    >
      <Image
        src={src()}
        fadeDuration={0}
        style={{ width: size, height: size, objectFit: "cover" }}
      />
    </View>
  );
}

const PACK_BADGE_MAP: Record<string, typeof packAiFrontier> = {
  "ai-frontier": packAiFrontier,
  "open-source-radar": packOpenSource,
  "cn-deep-reading": packCnReading,
  "hardcore-video": packHardcoreVideo,
  "x-ai-builders": packXBuilders,
  "cn-social-thinkers": packCnSocial,
};

export function DiscoverPackBadge(props: { packId: string; size?: number }) {
  const size = props.size ?? 40;
  const radius = Math.round(size * 0.25);
  const src = () => PACK_BADGE_MAP[props.packId] ?? packAiFrontier;

  return (
    <View
      class="shrink-0 overflow-hidden bg-muted border border-black/5 dark:border-white/10"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        borderCurve: "continuous",
      }}
    >
      <Image
        src={src()}
        fadeDuration={0}
        style={{ width: size, height: size, objectFit: "cover" }}
      />
    </View>
  );
}
