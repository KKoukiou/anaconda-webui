/*
 * Copyright (C) 2026 Red Hat, Inc.
 * SPDX-License-Identifier: LGPL-2.1-or-later
 */

import cockpit from "cockpit";

import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Alert } from "@patternfly/react-core/dist/esm/components/Alert/index.js";
import { Button } from "@patternfly/react-core/dist/esm/components/Button/index.js";
import { Checkbox } from "@patternfly/react-core/dist/esm/components/Checkbox/index.js";
import { Form, FormGroup, FormSection } from "@patternfly/react-core/dist/esm/components/Form/index.js";
import { MenuToggle } from "@patternfly/react-core/dist/esm/components/MenuToggle/index.js";
import { Modal, ModalBody, ModalFooter, ModalHeader, ModalVariant } from "@patternfly/react-core/dist/esm/components/Modal/index.js";
import { Select, SelectList, SelectOption } from "@patternfly/react-core/dist/esm/components/Select/index.js";
import { Spinner } from "@patternfly/react-core/dist/esm/components/Spinner/index.js";
import { Title } from "@patternfly/react-core/dist/esm/components/Title/index.js";
import { Flex } from "@patternfly/react-core/dist/esm/layouts/Flex/index.js";
import { Grid, GridItem } from "@patternfly/react-core/dist/esm/layouts/Grid/index.js";

import {
    createPartitioningFromRequest,
    getAutopartConfiguration,
    getAutopartDBusRequest,
    getPartitioningRequest,
    setPartitioningRequest,
} from "../../../apis/storage_partitioning.js";

import { StorageContext } from "../../../contexts/Common.jsx";

import { useMountPointConstraints } from "../../../hooks/Storage.jsx";

import { ListingTable } from "cockpit-components-table.jsx";

import "./PartitioningScheme.scss";

const _ = cockpit.gettext;
const idPrefix = "partitioning-scheme";

// Each preview creates and configures a partitioning, so wait for the user to stop fiddling.
const PREVIEW_DEBOUNCE_MS = 300;

const schemeLabels = {
    BTRFS: {
        getDescription: () => _("Snapshots and compression, with volumes sharing one pool"),
        getLabel: () => _("Btrfs"),
    },
    LVM: {
        getDescription: () => _("Volumes that can be resized after installation"),
        getLabel: () => _("LVM"),
    },
    LVM_THINP: {
        getDescription: () => _("Advanced LVM with thin provisioning"),
        getLabel: () => _("LVM thin provisioning"),
    },
    PLAIN: {
        getDescription: () => _("Simple and traditional layout"),
        getLabel: () => _("Standard partitions"),
    },
    STRATIS: {
        getDescription: () => _("Modern storage pooling"),
        getLabel: () => _("Stratis"),
    },
};

// A scheme this version has no name for is still usable, so fall back to its id.
const describeScheme = ({ hasFileSystemType, id }) => ({
    description: schemeLabels[id]?.getDescription(),
    hasFileSystemType,
    id,
    title: schemeLabels[id]?.getLabel() ?? id,
});

const getDefaultConfig = ({ defaultFileSystem, defaultScheme }) => ({
    excluded: [],
    fileSystem: defaultFileSystem,
    scheme: defaultScheme,
});

const getMountPointLabel = mountPoint => (
    mountPoint === "swap"
        ? _("Create a swap partition")
        : cockpit.format(_("Create a separate $0 partition"), mountPoint)
);

// A device without a mount point is swap, which is excluded under that name.
const getExcludeKey = device => device.mountPoint || device.format;

// One empty list for every render. Passing a fresh [] would look like a change
// to React and the previews would recompute on every render.
const NO_MOUNT_POINTS = [];

// Only a layout that excludes nothing shows what the scheme creates. The
// user's own layout misses whatever they unchecked.
const getOptionalMountPoints = ({ constraints, devices }) => {
    const required = (constraints ?? []).map(constraint => constraint["mount-point"].v);
    const inLayout = (devices ?? []).map(getExcludeKey);

    return [...new Set(inLayout)]
            .filter(mountPoint => !required.includes(mountPoint))
            .sort();
};

// Run requests in order, so the user's layout is the last one configured.
const useLayoutPreviews = ({ reclaimActions, requests }) => {
    const [previews, setPreviews] = useState([]);
    const computed = useRef(new Map());
    const latestRequest = useRef(0);
    const queue = useRef(Promise.resolve());

    useEffect(() => {
        const requestId = ++latestRequest.current;
        // A layout is only good for the request object it was computed from.
        // Forget the ones that are not on screen anymore.
        const current = new Set(requests.map(({ request }) => request));
        for (const request of computed.current.keys()) {
            if (!current.has(request)) {
                computed.current.delete(request);
            }
        }

        const pending = requests.filter(({ request }) => !computed.current.has(request));

        // Show the computed layouts and the spinner for the ones that run again.
        setPreviews(requests.map(({ id, request }) => (
            computed.current.get(request) ?? { id, isLoading: true }
        )));

        // Nothing to run, the previews on screen stay.
        if (pending.length === 0) {
            return;
        }

        const timer = setTimeout(() => {
            queue.current = queue.current.catch(() => {}).then(async () => {
                if (requestId !== latestRequest.current) {
                    return;
                }

                for (const { id, request } of pending) {
                    try {
                        const { layout } = await createPartitioningFromRequest({ configure: true, reclaimActions, request });
                        computed.current.set(request, { devices: layout, id, isLoading: false, request });
                    } catch (error) {
                        computed.current.set(request, { error, id, isLoading: false, request });
                    }
                }

                if (requestId === latestRequest.current) {
                    setPreviews(requests.map(({ id, request }) => (
                        computed.current.get(request) ?? { id, isLoading: true }
                    )));
                }
            });
        }, PREVIEW_DEBOUNCE_MS);

        return () => clearTimeout(timer);
    }, [reclaimActions, requests]);

    // A request that changed has no preview yet, so the spinner shows right away.
    return requests.map(({ id, request }) => (
        previews.find(preview => preview.request === request) ?? { id, isLoading: true }
    ));
};

const SelectField = ({ id, label, onChange, options, value }) => {
    const [isOpen, setIsOpen] = useState(false);

    return (
        <FormGroup label={label} fieldId={`${id}-toggle`}>
            <Select
              id={id}
              isOpen={isOpen}
              selected={value}
              onSelect={(_ev, selected) => { onChange(selected); setIsOpen(false) }}
              onOpenChange={setIsOpen}
              toggle={toggleRef => (
                  <MenuToggle
                    ref={toggleRef}
                    id={`${id}-toggle`}
                    isExpanded={isOpen}
                    isFullWidth
                    onClick={() => setIsOpen(!isOpen)}
                  >
                      {options.find(option => option.id === value).title}
                  </MenuToggle>
              )}
            >
                <SelectList>
                    {options.map(({ description, id: optionId, title }) => (
                        <SelectOption
                          key={optionId}
                          id={`${id}-${optionId}`}
                          value={optionId}
                          description={description}
                        >
                            {title}
                        </SelectOption>
                    ))}
                </SelectList>
            </Select>
        </FormGroup>
    );
};

const LayoutPreview = ({ devices, error }) => {
    if (error) {
        return (
            <Alert
              isInline
              variant="warning"
              id={idPrefix + "-preview-error"}
              title={_("Cannot create this layout on the selected disks")}
            >
                {error.message || String(error)}
            </Alert>
        );
    }

    if (!devices) {
        return null;
    }

    // Mount points in path order, then devices without one such as swap.
    const sorted = [...devices].sort((a, b) => {
        if (!a.mountPoint || !b.mountPoint) {
            return (a.mountPoint ? 0 : 1) - (b.mountPoint ? 0 : 1);
        }
        return a.mountPoint.localeCompare(b.mountPoint);
    });

    return (
        <ListingTable
          aria-label={_("Storage layout preview")}
          columns={[
              { title: _("Mount point") },
              { title: _("Size") },
              { title: _("Type") },
          ]}
          id={idPrefix + "-preview"}
          rows={sorted.map(({ deviceName, format, mountPoint, size }) => ({
              columns: [
                  { props: { className: idPrefix + "__mount-point" }, title: mountPoint || format },
                  cockpit.format_bytes(size),
                  format,
              ],
              props: {
                  "data-device": deviceName,
                  "data-format": format,
                  "data-mount": mountPoint,
                  key: deviceName,
              },
          }))}
          variant="compact"
        />
    );
};

const ConfigureModal = ({ initialConfig, initialRequest, onCancel, onSave, reclaimActions }) => {
    const { partitioningOptions } = useContext(StorageContext);
    const { supportedFileSystems } = partitioningOptions;
    const schemes = partitioningOptions.supportedSchemes.map(describeScheme);
    const constraints = useMountPointConstraints();
    const [config, setConfig] = useState(initialConfig);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState();

    // Mount points each scheme creates, cached so switching does not reuse the
    // list of the previous scheme.
    const [mountPointsByScheme, setMountPointsByScheme] = useState({});
    const mountPointsKnown = Object.hasOwn(mountPointsByScheme, config.scheme);
    const optionalMountPoints = mountPointsByScheme[config.scheme] ?? NO_MOUNT_POINTS;

    // Excluding a mount point this scheme does not create changes nothing.
    const hasEffectiveExclusions = config.excluded.some(
        mountPoint => optionalMountPoints.includes(mountPoint)
    );
    // The layout without exclusions shows which mount points the scheme creates.
    // It is needed while they are unknown, and to show what an exclusion dropped.
    const needsBaseline = config.excluded.length > 0 && (!mountPointsKnown || hasEffectiveExclusions);

    const scheme = schemes.find(s => s.id === config.scheme);
    const hasFileSystemType = scheme?.hasFileSystemType ?? false;
    // Keep the exclusions this scheme ignores, a switch back may create them.
    const request = useMemo(
        () => getAutopartDBusRequest({ ...config, baseRequest: initialRequest, hasFileSystemType }),
        [config, hasFileSystemType, initialRequest]
    );
    const baselineRequest = useMemo(
        () => getAutopartDBusRequest({
            baseRequest: initialRequest,
            excluded: NO_MOUNT_POINTS,
            fileSystem: config.fileSystem,
            hasFileSystemType,
            scheme: config.scheme,
        }),
        [config.fileSystem, config.scheme, hasFileSystemType, initialRequest]
    );
    const layoutId = "layout:" + config.scheme;
    const baselineId = "baseline:" + config.scheme;
    const requests = useMemo(
        () => (needsBaseline
            ? [{ id: baselineId, request: baselineRequest }, { id: layoutId, request }]
            : [{ id: layoutId, request }]),
        [baselineId, baselineRequest, layoutId, needsBaseline, request]
    );
    const previews = useLayoutPreviews({ reclaimActions, requests });
    const layoutPreview = previews[previews.length - 1];
    const baselinePreview = needsBaseline ? previews[0] : layoutPreview;
    const { devices, error, isLoading: isPreviewLoading } = layoutPreview;

    // An ignored exclusion only leaves the preview once the mount points are known.
    const isLoading = isPreviewLoading || (config.excluded.length > 0 && !mountPointsKnown);

    useEffect(() => {
        const expectedId = needsBaseline ? baselineId : layoutId;

        // Previews from the previous request are still here, skip them.
        if (baselinePreview.id !== expectedId) {
            return;
        }

        if (baselinePreview.error) {
            // No layout to read mount points from, treat the scheme as computed.
            setMountPointsByScheme(previous => ({ ...previous, [config.scheme]: NO_MOUNT_POINTS }));
            return;
        }

        if (!baselinePreview.devices) {
            return;
        }

        const mountPoints = getOptionalMountPoints({ constraints, devices: baselinePreview.devices });
        setMountPointsByScheme(previous => ({ ...previous, [config.scheme]: mountPoints }));
    }, [baselineId, baselinePreview, config.scheme, constraints, layoutId, needsBaseline]);

    const toggleMountPoint = (mountPoint, isCreated) => setConfig({
        ...config,
        excluded: isCreated
            ? config.excluded.filter(excluded => excluded !== mountPoint)
            : [...config.excluded, mountPoint],
    });

    const handleSave = async () => {
        setIsSubmitting(true);
        setSubmitError();
        try {
            await onSave(request);
        } catch (exception) {
            setSubmitError(exception);
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleCancel = async () => {
        setIsSubmitting(true);
        setSubmitError();
        try {
            await onCancel();
        } catch (exception) {
            setSubmitError(exception);
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <Modal
          id={idPrefix + "-modal"}
          isOpen
          onClose={handleCancel}
          variant={ModalVariant.medium}
        >
            <ModalHeader />
            <ModalBody>
                <Grid hasGutter>
                    <GridItem span={6}>
                        <Form onSubmit={e => { e.preventDefault(); return false }}>
                            <SelectField
                              id={idPrefix + "-scheme"}
                              label={_("Partitioning scheme")}
                              value={config.scheme}
                              onChange={newScheme => setConfig({ ...config, scheme: newScheme })}
                              options={schemes}
                            />
                            {hasFileSystemType &&
                            <SelectField
                              id={idPrefix + "-file-system"}
                              label={_("File system")}
                              value={config.fileSystem}
                              onChange={fileSystem => setConfig({ ...config, fileSystem })}
                              options={supportedFileSystems.map(id => ({ id, title: id }))}
                            />}
                            {optionalMountPoints.length > 0 &&
                            <FormGroup>
                                {optionalMountPoints.map(mountPoint => (
                                    <Checkbox
                                      key={mountPoint}
                                      id={`${idPrefix}-create-${mountPoint.replace(/^\//, "").replace(/\//g, "-")}`}
                                      label={getMountPointLabel(mountPoint)}
                                      isChecked={!config.excluded.includes(mountPoint)}
                                      isDisabled={isLoading}
                                      onChange={(_ev, isCreated) => toggleMountPoint(mountPoint, isCreated)}
                                    />
                                ))}
                            </FormGroup>}
                            <Button
                              variant="link"
                              isInline
                              id={idPrefix + "-reset"}
                              onClick={() => setConfig(getDefaultConfig(partitioningOptions))}
                            >
                                {_("Reset to defaults")}
                            </Button>
                        </Form>
                    </GridItem>
                    <GridItem span={6}>
                        <Flex spaceItems={{ default: "spaceItemsSm" }} direction={{ default: "column" }}>
                            <Title headingLevel="h4">{_("Preview")}</Title>
                            {isLoading
                                ? <Spinner size="xl" id={idPrefix + "-preview-spinner"} />
                                : <LayoutPreview devices={devices} error={error} />}
                            {submitError &&
                            <Alert
                              isInline
                              variant="danger"
                              id={idPrefix + "-submit-error"}
                              title={_("Cannot apply this storage layout")}
                            >
                                {submitError.message || String(submitError)}
                            </Alert>}
                        </Flex>
                    </GridItem>
                </Grid>
            </ModalBody>
            <ModalFooter>
                <Button
                  variant="primary"
                  id={idPrefix + "-save"}
                  isDisabled={isLoading || !!error || isSubmitting}
                  onClick={handleSave}
                >
                    {_("Save")}
                </Button>
                <Button
                  variant="link"
                  id={idPrefix + "-cancel"}
                  isDisabled={isLoading || isSubmitting}
                  onClick={handleCancel}
                >
                    {_("Cancel")}
                </Button>
            </ModalFooter>
        </Modal>
    );
};

export const PartitioningScheme = () => {
    const { partitioning, partitioningOptions, reclaimActions } = useContext(StorageContext);
    const [modalState, setModalState] = useState();
    // The request is the configuration. Keeping a copy here would go stale as
    // soon as the screen is left and remounted.
    const config = getAutopartConfiguration(
        partitioning.requests[0],
        partitioningOptions.defaultFileSystem
    );
    const scheme = describeScheme(
        partitioningOptions.supportedSchemes.find(s => s.id === config.scheme)
    );

    const openModal = async () => {
        // The store keeps requests without DBus variants, but the modal has to
        // build and restore the request in the form the backend accepts.
        const request = await getPartitioningRequest({ partitioning: partitioning.path });
        setModalState({ config, partitioningPath: partitioning.path, request });
    };

    const closeWithRequest = async request => {
        await setPartitioningRequest({ partitioning: modalState.partitioningPath, request });
        setModalState();
    };

    return (
        <FormSection title={<Title headingLevel="h3">{_("Storage layout")}</Title>}>
            <FormGroup>
                <Flex direction={{ default: "row" }} spaceItems={{ default: "spaceItemsSm" }} alignItems={{ default: "alignItemsBaseline" }}>
                    <div id={idPrefix + "-summary"}>
                        {cockpit.format(_("Storage will be automatically configured using $0."), scheme.title)}
                    </div>
                    <Button
                      variant="link"
                      isInline
                      id={idPrefix + "-change"}
                      onClick={openModal}
                    >
                        {_("Change")}
                    </Button>
                </Flex>
            </FormGroup>
            {modalState &&
            <ConfigureModal
              initialConfig={modalState.config}
              initialRequest={modalState.request}
              onCancel={() => closeWithRequest(modalState.request)}
              onSave={closeWithRequest}
              reclaimActions={reclaimActions}
            />}
        </FormSection>
    );
};
