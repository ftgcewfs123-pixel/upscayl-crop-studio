/**
 * Upscayl Crop Studio does not send telemetry. The upstream PostHog wrapper
 * is intentionally not initialized so image processing stays on this machine.
 */
const PostHogProviderWrapper = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  return <>{children}</>;
};

export default PostHogProviderWrapper;
